package proxy

import (
	"bufio"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
	"time"

	"github.com/frostlock/proxy/internal/lease"
)

func signTestToken(t *testing.T, priv ed25519.PrivateKey, p lease.Payload) string {
	t.Helper()
	raw, err := json.Marshal(p)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	b64 := base64.RawURLEncoding.EncodeToString(raw)
	sig := ed25519.Sign(priv, []byte(b64))
	return b64 + "." + hex.EncodeToString(sig)
}

func TestProxyLiveStreamingSocketSeveredAtExactTTL(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}

	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/stream" {
			w.Header().Set("Content-Type", "application/x-ndjson")
			flusher, _ := w.(http.Flusher)
			for i := 0; i < 40; i++ {
				select {
				case <-r.Context().Done():
					return
				default:
				}
				_, err := w.Write([]byte(`{"msg":"telemetry-frame"}` + "\n"))
				if err != nil {
					return
				}
				if flusher != nil {
					flusher.Flush()
				}
				time.Sleep(60 * time.Millisecond)
			}
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer target.Close()

	u, _ := url.Parse(target.URL)
	srvHandler := NewServer(pub, map[string]*url.URL{"promo-engine": u}, nil, "LOCAL_SIM")
	srv := httptest.NewUnstartedServer(srvHandler)
	WithConnTracking(srv.Config)
	srv.Start()
	defer srv.Close()

	// 1. No lease -> 401
	resp, err := http.Get(srv.URL + "/proxy/promo-engine/diag")
	if err != nil {
		t.Fatalf("get unauth: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without lease, got %d", resp.StatusCode)
	}

	// 2. Valid 550ms Tier 0 lease -> forbidden paths blocked, live streaming connection severed at T=0
	now := time.Now()
	expiresAt := now.Add(550 * time.Millisecond)
	tok := signTestToken(t, priv, lease.Payload{
		LeaseID:          "lease-go-stream-1",
		PrincipalID:      "alice",
		PrincipalKind:    "Human",
		Tier:             0,
		TargetServiceID:  "promo-engine",
		AllowedAction:    "ReadDiagnostics",
		StsBreakglassTag: true,
		IssuedAtMs:       now.UnixMilli(),
		ExpiresAtMs:      expiresAt.UnixMilli(),
		TTLSeconds:       1,
	})

	flushReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/proxy/promo-engine/action/FlushCache", nil)
	flushReq.Header.Set("X-Frostlock-Lease", tok)
	resp, err = http.DefaultClient.Do(flushReq)
	if err != nil {
		t.Fatalf("flush request: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 on FlushCache, got %d", resp.StatusCode)
	}

	streamReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/proxy/promo-engine/stream", nil)
	streamReq.Header.Set("X-Frostlock-Lease", tok)
	streamResp, err := http.DefaultClient.Do(streamReq)
	if err != nil {
		t.Fatalf("open stream: %v", err)
	}
	defer func() { _ = streamResp.Body.Close() }()

	scanner := bufio.NewScanner(streamResp.Body)
	frames := 0
	for scanner.Scan() {
		frames++
	}
	severedAt := time.Now()

	if frames < 2 {
		t.Fatalf("expected >=2 frames before TTL expiry, got %d", frames)
	}
	drift := severedAt.Sub(expiresAt)
	if drift < -50*time.Millisecond || drift > 450*time.Millisecond {
		t.Fatalf("expected severance near TTL expiry, got drift=%v", drift)
	}

	// 3. Post-expiry request must fail with 401
	afterReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/proxy/promo-engine/diag", nil)
	afterReq.Header.Set("X-Frostlock-Lease", tok)
	resp, err = http.DefaultClient.Do(afterReq)
	if err != nil {
		t.Fatalf("after expiry request: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after expiry, got %d", resp.StatusCode)
	}
}

func TestProxyConcurrentKillSwitchRaceSafe(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}

	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer target.Close()

	u, _ := url.Parse(target.URL)
	srvHandler := NewServer(pub, map[string]*url.URL{"promo-engine": u}, nil, "LOCAL_SIM")
	srv := httptest.NewUnstartedServer(srvHandler)
	WithConnTracking(srv.Config)
	srv.Start()
	defer srv.Close()

	now := time.Now()
	leaseID := "lease-go-race-1"
	tok := signTestToken(t, priv, lease.Payload{
		LeaseID:          leaseID,
		PrincipalID:      "alice",
		PrincipalKind:    "Human",
		Tier:             1,
		TargetServiceID:  "promo-engine",
		AllowedAction:    "ShedTraffic",
		StsBreakglassTag: true,
		IssuedAtMs:       now.UnixMilli(),
		ExpiresAtMs:      now.Add(15 * time.Second).UnixMilli(),
		TTLSeconds:       15,
	})

	// Unsigned revoke attempt must be rejected (401)
	badRevoke, _ := http.NewRequest(http.MethodPost, srv.URL+"/admin/revoke/"+leaseID, nil)
	badResp, err := http.DefaultClient.Do(badRevoke)
	if err != nil {
		t.Fatalf("unsigned revoke: %v", err)
	}
	_ = badResp.Body.Close()
	if badResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 on unsigned admin revoke, got %d", badResp.StatusCode)
	}

	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 4; j++ {
				req, _ := http.NewRequest(http.MethodGet, srv.URL+"/proxy/promo-engine/diag", nil)
				req.Header.Set("X-Frostlock-Lease", tok)
				if r, e := http.DefaultClient.Do(req); e == nil {
					_ = r.Body.Close()
				}
			}
		}()
	}

	// Signed admin revoke fires concurrently mid-flight
	time.Sleep(15 * time.Millisecond)
	adminSig := hex.EncodeToString(ed25519.Sign(priv, []byte("REVOKE:"+leaseID)))
	revReq, _ := http.NewRequest(http.MethodPost, srv.URL+"/admin/revoke/"+leaseID, nil)
	revReq.Header.Set("X-Frostlock-Admin-Sig", adminSig)
	revResp, err := http.DefaultClient.Do(revReq)
	if err != nil {
		t.Fatalf("signed revoke: %v", err)
	}
	_ = revResp.Body.Close()
	if revResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on signed admin revoke, got %d", revResp.StatusCode)
	}

	wg.Wait()

	// Every post-revoke call must return 401
	postReq, _ := http.NewRequest(http.MethodGet, srv.URL+"/proxy/promo-engine/diag", nil)
	postReq.Header.Set("X-Frostlock-Lease", tok)
	postResp, err := http.DefaultClient.Do(postReq)
	if err != nil {
		t.Fatalf("post revoke: %v", err)
	}
	_ = postResp.Body.Close()
	if postResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 post revoke, got %d", postResp.StatusCode)
	}
}
