//go:build tsnet

package tsnetlisten

import (
	"fmt"
	"net"
	"os"

	"tailscale.com/tsnet"
)

// Listen joins a real Tailscale WireGuard mesh via embedded tsnet when TS_AUTHKEY is provided.
// Falls back cleanly to local loopback if TS_AUTHKEY is unset.
func Listen(addr, hostname string) (net.Listener, string, func() error, error) {
	authKey := os.Getenv("TS_AUTHKEY")
	if authKey == "" {
		ln, err := net.Listen("tcp", addr)
		if err != nil {
			return nil, "", nil, fmt.Errorf("listen local fallback %s: %w", addr, err)
		}
		return ln, "LOCAL_SIM", ln.Close, nil
	}

	ts := &tsnet.Server{
		Hostname:  hostname,
		AuthKey:   authKey,
		Ephemeral: true,
		Dir:       os.Getenv("TS_STATE_DIR"),
	}
	ln, err := ts.ListenTLS("tcp", ":443")
	if err != nil {
		// Fall back to plaintext inside tailnet if HTTPS certs aren't enabled yet on the tailnet
		ln, err = ts.Listen("tcp", ":8443")
		if err != nil {
			_ = ts.Close()
			return nil, "", nil, fmt.Errorf("tsnet listen: %w", err)
		}
	}
	return ln, "REAL_TSNET", func() error {
		_ = ln.Close()
		return ts.Close()
	}, nil
}
