import {createServer} from 'node:http';
import {Readable} from 'node:stream';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {openDatabase,sqliteDatabase} from './db.mjs';

export {sqliteDatabase as localDatabase};

export async function startServer({port=0,host='127.0.0.1',file=':memory:',build=true,env={},forceLocalDb=true}={}){
  const bundlePath=resolve('dist/server/index.js');
  if(build||!existsSync(bundlePath))execFileSync(process.execPath,['scripts/build.mjs'],{stdio:'inherit'});
  const worker=(await import(pathToFileURL(bundlePath).href+'?t='+Date.now())).default;
  const runtimeEnv={...process.env,...env};
  const DB=await openDatabase({file,env:runtimeEnv,forceLocal:forceLocalDb});
  const server=createServer(async(req,res)=>{
    const c=new AbortController();res.on('close',()=>c.abort());
    try{
      // Respect reverse proxy TLS termination (e.g. Render X-Forwarded-Proto: https)
      const fwdProto=String(req.headers['x-forwarded-proto']??'').split(',')[0].trim();
      const proto=(fwdProto==='https'||fwdProto==='http')?fwdProto:'http';
      const hostHeader=req.headers['x-forwarded-host']?.toString().split(',')[0].trim()||req.headers.host||'127.0.0.1';
      const raw=new Request(proto+'://'+hostHeader+req.url,{
        method:req.method,
        headers:req.headers,
        ...(!['GET','HEAD'].includes(req.method)?{body:Readable.toWeb(req),duplex:'half'}:{}),
        signal:c.signal
      });
      const response=await worker.fetch(raw,{...runtimeEnv,DB,STORAGE_BACKEND:DB.backend});
      res.writeHead(response.status,Object.fromEntries(response.headers));
      if(response.body)Readable.fromWeb(response.body).pipe(res);else res.end();
    }catch(e){console.error(e);if(!res.headersSent)res.writeHead(500);res.end();}
  });
  await new Promise((resolveFn,rejectFn)=>server.listen(port,host,resolveFn).on('error',rejectFn));
  return {
    url:'http://127.0.0.1:'+server.address().port,
    DB,
    close:async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await DB.close();}
  };
}

if(import.meta.url===pathToFileURL(resolve(process.argv[1]??'')).href){
  const port=Number(process.env.PORT??8787);
  const host=process.env.HOST??(process.env.RENDER?'0.0.0.0':'127.0.0.1');
  const file=process.env.SQLITE_PATH??'twiggy.sqlite';
  const prebuilt=existsSync(resolve('dist/server/index.js'))&&process.env.REBUILD!=='1';
  const s=await startServer({port,host,file,build:!prebuilt,forceLocalDb:false});
  console.log(`Twiggy Genie listening on http://${host}:${port} (storage: ${s.DB.backend})`);
  const shutdown=async()=>{await s.close();process.exit(0);};
  process.on('SIGINT',shutdown);
  process.on('SIGTERM',shutdown);
}
