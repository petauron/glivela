package control

type landingAcceptanceRequest struct {
	PeerID       string `json:"peerId,omitempty"`
	SnapshotID   string `json:"snapshotId"`
	Revision     uint64 `json:"revision"`
	ConfigSHA256 string `json:"configSha256"`
}
