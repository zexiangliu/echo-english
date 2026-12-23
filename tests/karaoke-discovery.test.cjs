const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createClient,ports}=require('../extension/karaoke-relay.js');
const sender={tab:{url:'https://www.youtube.com/watch?v=jNQXAC9IVRw'}};
const ok=value=>({ok:true,json:async()=>value});

test('discovery skips unrelated programs and routes jobs and model actions only to Echo',async()=>{
  const writes=[],calls=[];
  const client=createClient({fetcher:async(url,options)=>{
    calls.push(url);const target=new URL(url);
    assert.equal(target.hostname,'127.0.0.1');assert.equal(options.redirect,'error');
    assert.equal(options.headers['X-Echo-Client'],'echo-english');
    if(target.pathname==='/health')return ok(target.port==='8766'?{service:'echo-karaoke',version:1,maxSeconds:600}:{service:'another-app',version:1});
    writes.push({url,body:options.body});return ok({id:'a'.repeat(32),state:'queued'});
  }});
  const health=await client.request({action:'health'},sender);assert.equal(health.port,8766);
  await client.request({action:'start',videoId:'jNQXAC9IVRw',start:0,end:10},sender);
  await client.request({action:'model-install',model:'demucs-htdemucs'},sender);
  assert.deepEqual(writes.map(w=>w.url),['http://127.0.0.1:8766/jobs','http://127.0.0.1:8766/models/demucs-htdemucs/install']);
  assert.equal(calls.filter(url=>new URL(url).pathname!=='/health').length,2);
});

test('concurrent startup checks share one bounded scan and keep a live selected service',async()=>{
  let healths=0,primary=false;
  const client=createClient({fetcher:async url=>{
    const target=new URL(url);
    if(target.pathname==='/health'){healths++;return ok({service:target.port==='8769' || (primary && target.port==='8765')?'echo-karaoke':'other',version:1});}
    assert.equal(target.port,'8769');return ok({backings:[]});
  }});
  const message={action:'cached',videoId:'jNQXAC9IVRw'};
  await Promise.all([client.request(message,sender),client.request(message,sender)]);
  assert.equal(healths,ports.length);
  primary=true;assert.equal((await client.request({action:'health'},sender)).port,8769);
});

test('rechecks discover a restarted service, but failed writes are never replayed',async()=>{
  let activePort='8766',writes=0;
  const client=createClient({fetcher:async(url,options)=>{
    const target=new URL(url);
    if(target.pathname==='/health')return ok({service:target.port===activePort?'echo-karaoke':'other',version:1});
    writes++;throw Error('connection lost');
  }});
  await client.request({action:'health'},sender);
  await assert.rejects(client.request({action:'start',videoId:'jNQXAC9IVRw',start:0,end:2},sender),/无法连接/);
  assert.equal(writes,1);activePort='8768';assert.equal((await client.request({action:'health'},sender)).port,8768);
});

test('invalid senders and arbitrary actions or addresses never trigger discovery',async()=>{
  let calls=0;const client=createClient({fetcher:async()=>{calls++;return ok({});}});
  await assert.rejects(client.request({action:'health'},{tab:{url:'https://evil.test'}}));
  await assert.rejects(client.request({action:'fetch',url:'http://localhost:9999'},sender));
  await assert.rejects(client.request({action:'start',videoId:'aaaaaaaaaaa',start:0,end:2},sender));
  assert.equal(calls,0);
});

test('unrelated services or offline ports never receive a generation request',async()=>{
  let writes=0;
  const client=createClient({fetcher:async(url,options)=>{
    if(options.method==='POST')writes++;
    const port=Number(new URL(url).port);assert.ok(ports.includes(port));
    if(port%2)throw Error('offline');return ok({service:'other',version:1});
  }});
  await assert.rejects(client.request({action:'start',videoId:'jNQXAC9IVRw',start:0,end:2},sender),/本机伴奏服务/);
  assert.equal(writes,0);
});

test('a previously selected port taken by another app is revalidated before the next task',async()=>{
  let time=0,activePort='8766';const writes=[];
  const client=createClient({now:()=>time,fetcher:async(url,options)=>{
    const target=new URL(url);
    if(target.pathname==='/health')return ok({service:target.port===activePort?'echo-karaoke':'another-app',version:1});
    writes.push(target.port);return ok({id:'b'.repeat(32)});
  }});
  await client.request({action:'health'},sender);time=6000;activePort='8767';
  await client.request({action:'start',videoId:'jNQXAC9IVRw',start:0,end:2},sender);
  assert.deepEqual(writes,['8767']);
});

test('discovery timeout does not let a stalled port block finding Echo',async()=>{
  const client=createClient({probeTimeout:15,fetcher:async(url,options)=>{
    const port=new URL(url).port;
    if(port==='8765')return new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(Error('timeout')),{once:true}));
    return ok({service:port==='8766'?'echo-karaoke':'other',version:1});
  }});
  // AbortSignal.timeout uses an unref'ed timer; hold the fixture alive briefly.
  const keepAlive=setTimeout(()=>{},1000);
  try{assert.equal((await client.request({action:'health'},sender)).port,8766);}
  finally{clearTimeout(keepAlive);}
});
