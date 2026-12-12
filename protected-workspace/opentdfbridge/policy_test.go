package opentdfbridge

import "testing"

func TestPolicyGate(t *testing.T) {
	const kas = "https://opentdf.lan"
	const attr = "https://policy.lan/attr/classification/value/Confidential"
	const other = "https://policy.lan/attr/classification/value/Public"
	for _, tc := range []struct {
		name, trusted string
		expected []string
		encrypted bool
		keys, actual []string
		ok bool
	}{
		{"valid", kas, []string{attr}, true, []string{kas}, []string{attr}, true},
		{"plaintext", kas, []string{attr}, false, []string{kas}, []string{attr}, false},
		{"foreign kas", kas, []string{attr}, true, []string{"https://foreign.lan"}, []string{attr}, false},
		{"mixed kas", kas, []string{attr}, true, []string{kas,"https://foreign.lan"}, []string{attr}, false},
		{"no kas", kas, []string{attr}, true, nil, []string{attr}, false},
		{"downgrade", kas, []string{attr}, true, []string{kas}, []string{other}, false},
		{"empty policy", kas, nil, true, []string{kas}, nil, false},
		{"extra attr", kas, []string{attr}, true, []string{kas}, []string{attr,other}, false},
		{"duplicate attr", kas, []string{attr,other}, true, []string{kas}, []string{attr,attr}, false},
		{"http kas", "http://opentdf.lan", []string{attr}, true, []string{"http://opentdf.lan"}, []string{attr}, false},
		{"credential url", "https://a@opentdf.lan", []string{attr}, true, []string{"https://a@opentdf.lan"}, []string{attr}, false},
		{"reordered", kas, []string{attr,other}, true, []string{kas}, []string{other,attr}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := validatePolicy(tc.trusted, tc.expected, tc.encrypted, tc.keys, tc.actual)
			if (err == nil) != tc.ok {
				t.Fatalf("expected success %v, got %v", tc.ok, err)
			}
		})
	}
}
