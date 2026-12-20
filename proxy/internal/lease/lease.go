package lease

import (
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
)

// Payload matches the canonical Ed25519 signed lease claim format emitted by the Control Plane.
type Payload struct {
	LeaseID          string   `json:"leaseId"`
	PrincipalID      string   `json:"principalId"`
	PrincipalKind    string   `json:"principalKind"`
	Tier             int      `json:"tier"`
	TargetServiceID  string   `json:"targetServiceId"`
	AllowedAction    string   `json:"allowedAction"`
	SagaExecutionID  string   `json:"sagaExecutionId"`
	DryRunDigest     string   `json:"dryRunDigest"`
	WitnessIDs       []string `json:"witnessIds"`
	StsBreakglassTag bool     `json:"stsBreakglassTag"`
	StsSessionName   string   `json:"stsSessionName"`
	IssuedAtMs       int64    `json:"issuedAtMs"`
	ExpiresAtMs      int64    `json:"expiresAtMs"`
	TTLSeconds       int      `json:"ttlSeconds"`
	Nonce            string   `json:"nonce"`
}

func (p Payload) ExpiresAt() time.Time {
	return time.UnixMilli(p.ExpiresAtMs)
}

func ParseEd25519PublicKeyPEM(pemBytes []byte) (ed25519.PublicKey, error) {
	block, _ := pem.Decode(pemBytes)
	if block == nil {
		return nil, errors.New("failed to decode Ed25519 public key PEM")
	}
	pub, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, fmt.Errorf("parse PKIX key: %w", err)
	}
	edKey, ok := pub.(ed25519.PublicKey)
	if !ok {
		return nil, errors.New("public key is not Ed25519")
	}
	return edKey, nil
}

// VerifyToken checks structure, Ed25519 signature, stsBreakglassTag, and wall-clock expiry.
func VerifyToken(pub ed25519.PublicKey, token string, now time.Time) (Payload, error) {
	var zero Payload
	parts := strings.Split(token, ".")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return zero, errors.New("MALFORMED_TOKEN")
	}
	sig, err := hex.DecodeString(parts[1])
	if err != nil || len(sig) != ed25519.SignatureSize {
		return zero, errors.New("INVALID_SIGNATURE_FORMAT")
	}
	if !ed25519.Verify(pub, []byte(parts[0]), sig) {
		return zero, errors.New("INVALID_SIGNATURE")
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return zero, errors.New("INVALID_PAYLOAD_ENCODING")
	}
	var p Payload
	if err := json.Unmarshal(raw, &p); err != nil {
		return zero, errors.New("INVALID_PAYLOAD_JSON")
	}
	if p.LeaseID == "" || p.TargetServiceID == "" || p.PrincipalID == "" {
		return zero, errors.New("MISSING_REQUIRED_CLAIM")
	}
	if !p.StsBreakglassTag {
		return zero, errors.New("MISSING_STS_BREAKGLASS_TAG")
	}
	nowMs := now.UnixMilli()
	if nowMs >= p.ExpiresAtMs {
		return zero, errors.New("LEASE_EXPIRED")
	}
	if nowMs+5000 < p.IssuedAtMs {
		return zero, errors.New("LEASE_NOT_YET_VALID")
	}
	return p, nil
}

// Registry tracks revoked lease IDs atomically so revoked leases never reconnect.
type Registry struct {
	mu      sync.RWMutex
	revoked map[string]string
}

func NewRegistry() *Registry {
	return &Registry{revoked: make(map[string]string)}
}

func (r *Registry) Revoke(leaseID, reason string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.revoked[leaseID] = reason
}

func (r *Registry) IsRevoked(leaseID string) (string, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	reason, ok := r.revoked[leaseID]
	return reason, ok
}
