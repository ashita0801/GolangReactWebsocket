package main

import "testing"

func TestIsAllowedOrigin(t *testing.T) {
	t.Setenv("ALLOWED_ORIGIN", "https://golangreactwebsocket.pages.dev")

	tests := []struct {
		name   string
		origin string
		want   bool
	}{
		{name: "configured Pages origin", origin: "https://golangreactwebsocket.pages.dev", want: true},
		{name: "different origin", origin: "https://example.com", want: false},
		{name: "lookalike hostname", origin: "https://golangreactwebsocket.pages.dev.example.com", want: false},
		{name: "missing origin", origin: "", want: false},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := isAllowedOrigin(test.origin); got != test.want {
				t.Errorf("isAllowedOrigin(%q) = %t, want %t", test.origin, got, test.want)
			}
		})
	}
}
