package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/frostlock/proxy/internal/audit"
	"github.com/frostlock/proxy/internal/lease"
	"github.com/frostlock/proxy/internal/proxy"
	tsnetlisten "github.com/frostlock/proxy/internal/tsnet"
)

func loadPublicKey() ed25519.PublicKey {
	if pemPath := os.Getenv("FROSTLOCK_LEASE_PUBKEY_PATH"); pemPath != "" {
		raw, err := os.ReadFile(pemPath)
		if err != nil {
			log.Fatalf("read pubkey: %v", err)
		}
		pub, err := lease.ParseEd25519PublicKeyPEM(raw)
		if err != nil {
			log.Fatalf("parse pubkey: %v", err)
		}
		return pub
	}
	if pemStr := os.Getenv("FROSTLOCK_LEASE_PUBKEY_PEM"); pemStr != "" {
		pub, err := lease.ParseEd25519PublicKeyPEM([]byte(pemStr))
		if err != nil {
			log.Fatalf("parse inline pubkey: %v", err)
		}
		return pub
	}
	if cpURL := strings.TrimRight(os.Getenv("FROSTLOCK_CONTROL_PLANE_URL"), "/"); cpURL != "" {
		client := &http.Client{Timeout: 5 * time.Second}
		resp, err := client.Get(cpURL + "/api/public-key")
		if err != nil {
			log.Fatalf("fetch pubkey from control plane: %v", err)
		}
		defer func() { _ = resp.Body.Close() }()
		body, err := io.ReadAll(resp.Body)
		if err != nil || resp.StatusCode != http.StatusOK {
			log.Fatalf("invalid pubkey response (%d): %v", resp.StatusCode, err)
		}
		pub, err := lease.ParseEd25519PublicKeyPEM(body)
		if err != nil {
			log.Fatalf("parse control plane pubkey: %v", err)
		}
		log.Printf("loaded Ed25519 signing public key from %s/api/public-key", cpURL)
		return pub
	}
	log.Println("WARNING: FROSTLOCK_LEASE_PUBKEY_* unset; generating ephemeral key (all external leases will fail closed)")
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		log.Fatalf("generate fallback key: %v", err)
	}
	return pub
}

func loadTargets() map[string]*url.URL {
	raw := os.Getenv("FROSTLOCK_TARGETS_JSON")
	if raw == "" {
		raw = `{"promo-engine":"http://127.0.0.1:44102","checkout-ledger":"http://127.0.0.1:44103","cart-redis":"http://127.0.0.1:44104","payments-gateway":"http://127.0.0.1:44105","telemetry-reader":"http://127.0.0.1:44106"}`
	}
	var m map[string]string
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		log.Fatalf("parse FROSTLOCK_TARGETS_JSON: %v", err)
	}
	out := make(map[string]*url.URL, len(m))
	for svc, target := range m {
		u, err := url.Parse(target)
		if err != nil {
			log.Fatalf("invalid target URL for %s: %v", svc, err)
		}
		out[svc] = u
	}
	return out
}

func main() {
	addr := os.Getenv("FROSTLOCK_LISTEN_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8443"
	}
	hostname := os.Getenv("FROSTLOCK_TS_HOSTNAME")
	if hostname == "" {
		hostname = "frostlock-breakglass-proxy"
	}

	ln, mode, closeFn, err := tsnetlisten.Listen(addr, hostname)
	if err != nil {
		log.Fatalf("failed to bind listener: %v", err)
	}
	defer func() { _ = closeFn() }()

	aud := audit.NewChain(os.Stdout)
	handler := proxy.NewServer(loadPublicKey(), loadTargets(), aud, mode)
	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
	}
	proxy.WithConnTracking(srv)

	log.Printf("FROSTLOCK proxy listening on %s (mode=%s)", ln.Addr().String(), mode)
	go func() {
		if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
			log.Fatalf("serve: %v", err)
		}
	}()

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	<-sig
	log.Println("shutting down FROSTLOCK proxy")
}
