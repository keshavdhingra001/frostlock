//go:build !tsnet

package tsnetlisten

import (
	"fmt"
	"net"
)

// Listen binds a local loopback listener when built without the Tailscale tsnet tag.
// Build with `-tags tsnet` and set TS_AUTHKEY to join a real WireGuard tailnet.
func Listen(addr, _hostname string) (net.Listener, string, func() error, error) {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, "", nil, fmt.Errorf("listen local %s: %w", addr, err)
	}
	return ln, "LOCAL_SIM", ln.Close, nil
}
