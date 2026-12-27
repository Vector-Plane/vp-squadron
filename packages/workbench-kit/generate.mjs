import {readFileSync,writeFileSync} from 'node:fs'
const tokens=JSON.parse(readFileSync(new URL('./tokens.json',import.meta.url),'utf8'))
const output=Object.entries(tokens).map(([mode,colors])=>{
const declarations=Object.entries(colors).map(([name,tone])=>{
if(!/^[a-z0-9-]+$/.test(name)||!/^#[0-9a-f]{6}([a-f0-9]{2})?$/.test(tone))throw Error('Invalid design token')
return '--'+name+':'+tone+';'
})
return (mode==='dark'?':root,':'')+':root[data-theme="'+mode+'"]{color-scheme:'+mode+';'+declarations.join('')+'}'
})
output.push(':root{--accent:var(--purple);--body:"DM Sans Variable",system-ui,sans-serif;--heading:"Manrope Variable",system-ui,sans-serif;--radius:7px;--gap:18px;--focus:var(--accent-button);--control:var(--field);--series1:var(--green);--series2:var(--amber);--series3:var(--accent)}')
output.push(':root[data-theme=contrast]{--text:white;--muted:white;--secondary:white;--faint:white;--line:white;--line-strong:white;--bg:black;--panel:black;--inset:black;--sidebar:black;--header:black;--field:black}')
writeFileSync(new URL('./tokens.css',import.meta.url),output.join('\n')+'\n')
