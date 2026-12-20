package proxy

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/frostlock/proxy/internal/audit"
	"github.com/frostlock/proxy/internal/lease"
)

var forbiddenPaths = map[string]bool{
	"/action/FlushCache":        true,
	"/action/DeployRelease":     true,
	"/action/SchemaMigration":   true,
	"/action/EscalatePrivilege": true,
}

type activeLease struct {
	payload lease.Payload
	ctx     context.Context
	cancel  context.CancelFunc
	conns   map[net.Conn]struct{}
	timer   *time.Timer
	revoked bool
}

// Server is a default-deny ephemeral break-glass reverse proxy with exact-millisecond
// context cancellation and net.Conn severance on TTL expiry or manual revocation.
type Server struct {
	pubKey   ed25519.PublicKey
	targets  map[string]*url.URL
	registry *lease.Registry
	audit    *audit.Chain
	mu       sync.Mutex
	leases   map[string]*activeLease
	mode     string
}

func NewServer(pubKey ed25519.PublicKey, targets map[string]*url.URL, aud *audit.Chain, mode string) *Server {
	if aud == nil {
		aud = audit.NewChain(nil)
	}
	return &Server{
		pubKey:   pubKey,
		targets:  targets,
		registry: lease.NewRegistry(),
		audit:    aud,
		leases:   make(map[string]*activeLease),
		mode:     mode,
	}
}

func (s *Server) getOrRegisterLease(p lease.Payload) (*activeLease, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if existing, ok := s.leases[p.LeaseID]; ok {
		return existing, !existing.revoked
	}

	ctx, cancel := context.WithDeadline(context.Background(), p.ExpiresAt())
	entry := &activeLease{
		payload: p,
		ctx:     ctx,
		cancel:  cancel,
		conns:   make(map[net.Conn]struct{}),
	}
	wait := time.Until(p.ExpiresAt())
	if wait < 0 {
		wait = 0
	}
	entry.timer = time.AfterFunc(wait, func() {
		s.SeverLease(p.LeaseID, "TTL_EXPIRED")
	})
	s.leases[p.LeaseID] = entry
	return entry, true
}

// SeverLease atomically marks a lease revoked, cancels all derived request contexts,
// and closes every active net.Conn bound to that lease.
func (s *Server) SeverLease(leaseID, reason string) int {
	s.registry.Revoke(leaseID, reason)

	s.mu.Lock()
	entry, ok := s.leases[leaseID]
	if !ok || entry.revoked {
		s.mu.Unlock()
		return 0
	}
	entry.revoked = true
	if entry.timer != nil {
		entry.timer.Stop()
	}
	cancel := entry.cancel
	conns := make([]net.Conn, 0, len(entry.conns))
	for c := range entry.conns {
		conns = append(conns, c)
	}
	entry.conns = make(map[net.Conn]struct{})
	principal := entry.payload.PrincipalID
	service := entry.payload.TargetServiceID
	scheduled := entry.payload.ExpiresAtMs
	s.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	now := time.Now()
	for _, c := range conns {
		_ = c.SetDeadline(now)
		_ = c.Close()
	}

	s.audit.Emit("TUNNEL_SEVERED", principal, service, leaseID,
		"Physically severed active WireGuard/TCP tunnel connections",
		map[string]any{
			"reason":               reason,
			"destroyedConnections": len(conns),
			"scheduledExpiresAtMs": scheduled,
			"severedAtMs":          now.UnixMilli(),
		},
	)
	return len(conns)
}

func (s *Server) trackConn(entry *activeLease, conn net.Conn) func() {
	if conn == nil {
		return func() {}
	}
	_ = conn.SetDeadline(entry.payload.ExpiresAt())

	s.mu.Lock()
	if entry.revoked {
		s.mu.Unlock()
		_ = conn.Close()
		return func() {}
	}
	entry.conns[conn] = struct{}{}
	s.mu.Unlock()

	return func() {
		s.mu.Lock()
		delete(entry.conns, conn)
		s.mu.Unlock()
	}
}

func (s *Server) writeJSON(w http.ResponseWriter, status int, body map[string]any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func (s *Server) verifyAdminRevokeSig(leaseID, sigHex string) bool {
	if len(s.pubKey) == 0 || sigHex == "" {
		return false
	}
	sig, err := hex.DecodeString(sigHex)
	if err != nil || len(sig) != ed25519.SignatureSize {
		return false
	}
	return ed25519.Verify(s.pubKey, []byte("REVOKE:"+leaseID), sig)
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/healthz" {
		s.writeJSON(w, http.StatusOK, map[string]any{"ok": true, "mode": s.mode})
		return
	}

	// Cryptographically authenticated manual kill-switch endpoint
	if r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/admin/revoke/") {
		leaseID := strings.TrimPrefix(r.URL.Path, "/admin/revoke/")
		if !s.verifyAdminRevokeSig(leaseID, r.Header.Get("X-Frostlock-Admin-Sig")) {
			s.writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "code": "INVALID_ADMIN_SIGNATURE"})
			return
		}
		closed := s.SeverLease(leaseID, "MANUAL_KILL_SWITCH")
		s.writeJSON(w, http.StatusOK, map[string]any{"ok": true, "leaseId": leaseID, "destroyedConnections": closed})
		return
	}

	if !strings.HasPrefix(r.URL.Path, "/proxy/") {
		s.writeJSON(w, http.StatusNotFound, map[string]any{
			"ok":    false,
			"code":  "ROUTE_NOT_FOUND",
			"error": "Default-deny proxy: path must match /proxy/:serviceId/*",
		})
		return
	}

	trimmed := strings.TrimPrefix(r.URL.Path, "/proxy/")
	parts := strings.SplitN(trimmed, "/", 2)
	serviceID := parts[0]
	upstreamPath := "/"
	if len(parts) == 2 {
		upstreamPath = "/" + parts[1]
	}

	token := r.Header.Get("X-Frostlock-Lease")
	if token == "" {
		token = r.URL.Query().Get("lease")
	}
	if token == "" {
		s.audit.Emit("TUNNEL_REJECTED", "unauthenticated", serviceID, "", "Missing Ed25519 lease token", nil)
		s.writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "code": "MISSING_LEASE_TOKEN"})
		return
	}

	p, err := lease.VerifyToken(s.pubKey, token, time.Now())
	if err != nil {
		s.audit.Emit("TUNNEL_REJECTED", "unknown", serviceID, "", "Lease rejected: "+err.Error(), nil)
		s.writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "code": err.Error()})
		return
	}
	if reason, revoked := s.registry.IsRevoked(p.LeaseID); revoked {
		s.audit.Emit("TUNNEL_REJECTED", p.PrincipalID, serviceID, p.LeaseID, "Lease revoked: "+reason, nil)
		s.writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "code": reason})
		return
	}
	if p.TargetServiceID != serviceID {
		s.audit.Emit("TUNNEL_REJECTED", p.PrincipalID, serviceID, p.LeaseID, "Target scope mismatch", nil)
		s.writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "code": "LEASE_SCOPE_MISMATCH"})
		return
	}
	if forbiddenPaths[upstreamPath] {
		s.audit.Emit("TUNNEL_REJECTED", p.PrincipalID, serviceID, p.LeaseID, "Forbidden freeze action: "+upstreamPath, nil)
		s.writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "code": "POLICY_HARD_BLOCK"})
		return
	}
	if strings.HasPrefix(upstreamPath, "/action/") {
		reqAction := strings.TrimPrefix(upstreamPath, "/action/")
		if p.Tier < 1 || p.AllowedAction != reqAction {
			s.audit.Emit("TUNNEL_REJECTED", p.PrincipalID, serviceID, p.LeaseID, "Action escalation denied", nil)
			s.writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "code": "LEASE_ACTION_ESCALATION_DENIED"})
			return
		}
	}

	targetURL, ok := s.targets[serviceID]
	if !ok {
		s.writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "code": "TARGET_UNREACHABLE"})
		return
	}

	entry, active := s.getOrRegisterLease(p)
	if !active {
		s.writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "code": "LEASE_REVOKED"})
		return
	}

	if conn, ok := r.Context().Value(connContextKey).(net.Conn); ok {
		defer s.trackConn(entry, conn)()
	}

	// Bind request context to BOTH client disconnect and lease expiry/revocation context.
	reqCtx, cancelReq := context.WithCancel(r.Context())
	defer cancelReq()
	stopWatch := context.AfterFunc(entry.ctx, cancelReq)
	defer stopWatch()

	transport := &http.Transport{
		DialContext: (&net.Dialer{
			Timeout:  3 * time.Second,
			Deadline: p.ExpiresAt(),
		}).DialContext,
		DisableKeepAlives: true,
	}
	defer transport.CloseIdleConnections()

	rp := &httputil.ReverseProxy{
		Transport:     transport,
		FlushInterval: 50 * time.Millisecond,
		Director: func(req *http.Request) {
			req.URL.Scheme = targetURL.Scheme
			req.URL.Host = targetURL.Host
			req.URL.Path = upstreamPath
			req.Host = targetURL.Host
			req.Header.Set("X-Frostlock-Verified-Principal", p.PrincipalID)
			req.Header.Set("X-Frostlock-Lease-Id", p.LeaseID)
			req.Header.Set("X-Frostlock-Sts-Breakglass", "true")
		},
		ModifyResponse: func(resp *http.Response) error {
			s.audit.Emit("TUNNEL_COMMAND", p.PrincipalID, serviceID, p.LeaseID,
				"Forwarded "+r.Method+" "+upstreamPath,
				map[string]any{"statusCode": resp.StatusCode},
			)
			return nil
		},
		ErrorHandler: func(rw http.ResponseWriter, req *http.Request, proxyErr error) {
			if _, revoked := s.registry.IsRevoked(p.LeaseID); revoked || entry.ctx.Err() != nil {
				return
			}
			s.writeJSON(rw, http.StatusBadGateway, map[string]any{"ok": false, "code": "UPSTREAM_ERROR", "error": proxyErr.Error()})
		},
	}

	rp.ServeHTTP(w, r.WithContext(reqCtx))
}

type ctxKey string

const connContextKey ctxKey = "frostlock-conn"

// WithConnTracking stores the underlying net.Conn in request context for deterministic SeverLease destruction.
func WithConnTracking(s *http.Server) {
	s.ConnContext = func(ctx context.Context, c net.Conn) context.Context {
		return context.WithValue(ctx, connContextKey, c)
	}
}
