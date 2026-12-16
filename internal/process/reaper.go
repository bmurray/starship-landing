// Package process holds container process-management helpers.
package process

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
)

// StartZombieReaper reaps orphaned child processes while ctx is live. Required
// when the binary runs as PID 1 in a container and spawns subprocesses.
func StartZombieReaper(ctx context.Context) {
	if os.Getpid() != 1 {
		return
	}
	sigchld := make(chan os.Signal, 1)
	signal.Notify(sigchld, syscall.SIGCHLD)
	go func() {
		defer signal.Stop(sigchld)
		for {
			select {
			case <-ctx.Done():
				return
			case <-sigchld:
				for {
					var status syscall.WaitStatus
					pid, err := syscall.Wait4(-1, &status, syscall.WNOHANG, nil)
					if pid <= 0 || err != nil {
						break
					}
					slog.Debug("reaped child process", slog.Int("pid", pid))
				}
			}
		}
	}()
}
