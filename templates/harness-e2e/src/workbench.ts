// HTTP observations. Pair only a disposable fixture, never the operator project.
import axios from 'axios'
import {performance} from 'node:perf_hooks'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
const port=Number(process.argv[2])
if(![4320,4352,4354].includes(port))throw Error('Use a reviewed local port')
const origin='http://127.0.0.1:'+port
const api=axios.create({baseURL:origin,proxy:false,maxRedirects:0,timeout:12000,validateStatus:()=>true})
async function observe(id:string,uri:string,expected:number,condition?:(data:any)=>boolean,auth?:string){
const correlation=randomUUID(), start=performance.now()
const r=await api.get(uri,{headers:{origin,'X-Correlation':correlation,...(auth?{Authorization:'Bearer '+auth}:{})}})
const match=r.status===expected&&(!condition||condition(r.data))
console.log(JSON.stringify({id,correlation,ms:Math.round(performance.now()-start),expected,status:r.status,match,cache:r.headers['cache-control'],verdict:match?'MATCH':'MISMATCH'}))
}
await observe('WB-01','/',200,data=>String(data).includes('/_next/'))
await observe('WB-02','/api/workbench',401)
await observe('WB-03','/api/planning',401)
await observe('WB-04','/api/exchange',401)
await observe('WB-05','/api/health',200)
await observe('WB-06','/api/replay?after=0',401)
if(port===4352){
const key=readFileSync(0,'utf8').trim()
const res=await api.post('/api/pair',{key},{headers:{origin,'X-Squadron':'1'}})
const session=res.data.session
if(session){
 await observe('WB-07','/api/workbench',200,d=>d.modules?.length>=15,session)
 await observe('WB-08','/api/replay?after=0',200,d=>Array.isArray(d.events),session)
 await observe('WB-09','/api/exchange',200,d=>Array.isArray(d.packages),session)
 await observe('WB-10','/api/planning',200,d=>Array.isArray(d.items),session)
 await observe('WB-11','/api/replay?after=99999999',409,undefined,session)
 await api.post('/api/logout',{},{headers:{origin,'X-Squadron':'1',Authorization:'Bearer '+session}})
 await observe('WB-12','/api/workbench',401,undefined,session)
}
}
