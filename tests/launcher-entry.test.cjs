const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');

test('source help explains foreground/background without installing or writing runtime files',()=>{
 const program=process.platform==='win32'?'powershell.exe':'bash';
 const prefix=process.platform==='win32'?['-NoProfile','-ExecutionPolicy','Bypass','-File',path.resolve('run.ps1')]:[path.resolve('run.sh')];
 const result=spawnSync(program,[...prefix,'--help'],{cwd:os.tmpdir(),encoding:'utf8',timeout:10000,env:{...process.env,PYTHONUTF8:'1'}});
 assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/--background/);assert.match(result.stdout,/--logs/);assert.doesNotMatch(result.stdout,/echo-karaoke start/);
});

test('POSIX one-key launcher handles symlinks and Chinese paths, installs before start and skips installation on reuse',{skip:process.platform==='win32'},()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'echo launcher 中文 '));
 try{
  const repo=path.join(dir,'repo with spaces');fs.mkdirSync(path.join(repo,'.venv/bin'),{recursive:true});fs.mkdirSync(path.join(repo,'karaoke'));
  fs.copyFileSync('run.sh',path.join(repo,'run.sh'));
  fs.writeFileSync(path.join(repo,'.venv/bin/python'),`#!/bin/sh
if [ "$2" = --reuse ];then
  if [ -f "$ECHO_TEST_MARKER.reuse" ];then echo reused;exit 0;fi
  exit 3
fi
printf '%s\\n' "$@"
`,{mode:0o755});
  fs.writeFileSync(path.join(repo,'karaoke/setup-and-start.sh'),'#!/bin/sh\n[ "$ECHO_INSTALL_ONLY" = 1 ] || exit 9\nprintf "installed\\n" >> "$ECHO_TEST_MARKER"\n');
  fs.symlinkSync(path.join(repo,'run.sh'),path.join(dir,'entry'));
  const marker=path.join(dir,'install.log'),env={...process.env,ECHO_TEST_MARKER:marker};
  const run=args=>spawnSync('bash',[path.join(dir,'entry'),...args],{encoding:'utf8',cwd:os.tmpdir(),timeout:5000,env});
  let result=run([]);assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/repo with spaces\/karaoke\/launcher.py/);assert.equal(fs.readFileSync(marker,'utf8'),'installed\n');
  result=run(['--background','--cache','a b 中文','--device','cpu']);assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/--background\n--cache\na b 中文\n--device\ncpu/);
  const before=fs.readFileSync(marker,'utf8');
  for(const action of ['--help','--status','--logs','--stop']){result=run([action]);assert.equal(result.status,0,result.stderr);}
  assert.equal(fs.readFileSync(marker,'utf8'),before);
  fs.writeFileSync(marker+'.reuse','');result=run([]);assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/reused/);assert.equal(fs.readFileSync(marker,'utf8'),before);
  fs.writeFileSync(path.join(repo,'karaoke/setup-and-start.sh'),'exit 7\n');fs.rmSync(marker+'.reuse');result=run([]);assert.equal(result.status,7);assert.doesNotMatch(result.stdout,/launcher.py/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('Windows new and compatibility installers parse natively with UTF-8 menu support',{skip:process.platform!=='win32'},()=>{
 assert.deepEqual([...fs.readFileSync('run.ps1').subarray(0,3)],[0xef,0xbb,0xbf]);
 for(const file of ['run.ps1','start-karaoke.ps1','karaoke/setup-windows.ps1']){
  const parsed=spawnSync('powershell.exe',['-NoProfile','-Command','$tokens=$null;$errors=$null;[System.Management.Automation.Language.Parser]::ParseFile($env:ECHO_TEST_SCRIPT,[ref]$tokens,[ref]$errors)|Out-Null;if($errors.Count){$errors|Out-String|Write-Error;exit 1}'],{encoding:'utf8',env:{...process.env,ECHO_TEST_SCRIPT:path.resolve(file)}});
  assert.equal(parsed.status,0,parsed.stderr);
 }
});
