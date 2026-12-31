// Package pi implements the bundled Pi harness driver. It spawns a real
// `pi --mode rpc` child and normalizes its wire dialect to pixip protocol v0.
package pi

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
)

// MinVersion is the oldest Pi/Pi-Bolt harness version accepted by this driver.
// Pinned to the 1.10.x Pi line that Pi-Bolt builds on — the oldest line this
// rewrite dogfoods against; 1.5.x-era floors are no longer tested or supported.
const MinVersion = "1.10.0"

var (
	piVersionPattern      = regexp.MustCompile(`(?i)\bpi\s+v?(\d+\.\d+\.\d+)`)
	genericVersionPattern = regexp.MustCompile(`\bv?(\d+\.\d+\.\d+)\b`)
)

type semver struct {
	major int
	minor int
	patch int
}

func parseSemver(value string) (semver, error) {
	parts := strings.Split(value, ".")
	if len(parts) != 3 {
		return semver{}, fmt.Errorf("invalid version %q", value)
	}
	numbers := make([]int, 3)
	for i, part := range parts {
		number, err := strconv.Atoi(part)
		if err != nil || number < 0 {
			return semver{}, fmt.Errorf("invalid version %q", value)
		}
		numbers[i] = number
	}
	return semver{major: numbers[0], minor: numbers[1], patch: numbers[2]}, nil
}

func (v semver) compare(other semver) int {
	switch {
	case v.major != other.major:
		return compareInt(v.major, other.major)
	case v.minor != other.minor:
		return compareInt(v.minor, other.minor)
	default:
		return compareInt(v.patch, other.patch)
	}
}

func (v semver) String() string {
	return fmt.Sprintf("%d.%d.%d", v.major, v.minor, v.patch)
}

func compareInt(a, b int) int {
	switch {
	case a < b:
		return -1
	case a > b:
		return 1
	default:
		return 0
	}
}

// ResolveBinary resolves the explicit --pi-binary value, or falls back to
// PATH lookup preferring pi-bolt (the dogfood harness) over plain pi.
func ResolveBinary(explicit string) (string, error) {
	if explicit != "" {
		path, err := exec.LookPath(explicit)
		if err != nil {
			return "", fmt.Errorf("pi binary %q not found: %w", explicit, err)
		}
		return path, nil
	}
	// Pi-Bolt is the dogfood harness, so PATH lookup prefers it; an explicit
	// --pi-binary value still wins over both.
	for _, candidate := range []string{"pi-bolt", "pi"} {
		path, err := exec.LookPath(candidate)
		if err == nil {
			return path, nil
		}
	}
	return "", errors.New("no pi or pi-bolt binary found on PATH; set --pi-binary")
}

// ProbeVersion runs `<binary> --version`, parses the harness version, and
// refuses versions below MinVersion.
func ProbeVersion(ctx context.Context, binary string) (string, error) {
	// #nosec G204 -- the driver binary is resolved/configured by trusted core.
	cmd := exec.CommandContext(ctx, binary, "--version")
	output, err := cmd.CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("probe pi version with %q --version: %w (output: %s)", binary, err, strings.TrimSpace(string(output)))
	}
	return checkVersionOutput(string(output))
}

func checkVersionOutput(output string) (string, error) {
	versionText := extractVersionText(output)
	if versionText == "" {
		return "", fmt.Errorf("could not parse pi version from %q", strings.TrimSpace(output))
	}
	version, err := parseSemver(versionText)
	if err != nil {
		return "", fmt.Errorf("parse pi version %q: %w", versionText, err)
	}
	minimum, err := parseSemver(MinVersion)
	if err != nil {
		return "", fmt.Errorf("parse minimum pi version %q: %w", MinVersion, err)
	}
	if version.compare(minimum) < 0 {
		return "", fmt.Errorf("pi version %s is below minimum supported version %s", version.String(), MinVersion)
	}
	return version.String(), nil
}

func extractVersionText(output string) string {
	if match := piVersionPattern.FindStringSubmatch(output); len(match) == 2 {
		return match[1]
	}
	if match := genericVersionPattern.FindStringSubmatch(output); len(match) == 2 {
		return match[1]
	}
	return ""
}
