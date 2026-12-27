export declare const protocolVersion: 1
export declare const kitVersion:"1.0.0"
export declare const observerScopes:readonly ["pipeline","checkpoints"]
export declare function compatible(v:unknown):v is 1
export type Summary = {tasks:number;completed:number;blocked:number}|{checkpoints:number}
export interface ReadTransport {status():Promise<"offline"|"connected"|"expired">; snapshot():Promise<Summary>;close():void}
