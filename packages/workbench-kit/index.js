export const protocolVersion=1
export const kitVersion="1.0.0"
export const observerScopes=Object.freeze(["pipeline","checkpoints"])
export function compatible(v){return v===protocolVersion}
