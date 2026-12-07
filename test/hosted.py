"""Exercise Orchard Pass enforcement and real SQL, with two native peers or a local image."""
import base64
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import duckdb
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

root=Path(__file__).resolve().parent.parent
config=json.loads((root/'test/worker_config.json').read_text())
cat=config['catalog']; repo=config['repo']; docker='--docker' in sys.argv
key=ec.generate_private_key(ec.SECP256R1())
def b64(data): return base64.urlsafe_b64encode(data).decode().rstrip('=')
pub=key.public_key().public_numbers()
jwks={'keys':[{'kty':'EC','crv':'P-256','kid':'local-test','alg':'ES256','use':'sig','x':b64(pub.x.to_bytes(32,'big')),'y':b64(pub.y.to_bytes(32,'big'))}]}
def token(**changes):
 claims={'iss':'https://fixture.invalid','aud':'https://worker.invalid','sub':'fixture-user','exp':int(time.time())+300};claims.update(changes)
 header={'alg':'ES256','kid':'local-test','typ':'at+jwt'}
 payload=b64(json.dumps(header).encode())+'.'+b64(json.dumps(claims).encode())
 r,s=decode_dss_signature(key.sign(payload.encode(),ec.ECDSA(hashes.SHA256())))
 return payload+'.'+b64(r.to_bytes(32,'big')+s.to_bytes(32,'big'))
class Issuer(BaseHTTPRequestHandler):
 def do_GET(self):
  body=json.dumps(jwks).encode();self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
 def log_message(self,*args): pass
issuer=ThreadingHTTPServer(('0.0.0.0' if docker else '127.0.0.1',0),Issuer)
threading.Thread(target=issuer.serve_forever,daemon=True).start()

def request(url, method='GET', credential=None):
 req=urllib.request.Request(url,method=method,headers={'Authorization':'Bearer '+credential} if credential else {})
 try:
  with urllib.request.urlopen(req,timeout=5) as r:return r.status
 except urllib.error.HTTPError as r:return r.code

def port():
 with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]

processes=[];containers=[];proxy=None
with tempfile.TemporaryDirectory(prefix=repo+'-hosted-') as temporary:
 try:
  env={**os.environ,'VGI_ORCHARD_HOSTED':'true','VGI_JWT_ISSUER':'https://fixture.invalid','VGI_JWT_AUDIENCE':'https://worker.invalid',
       'VGI_JWT_JWKS_URI':f'http://{"host.docker.internal" if docker else "127.0.0.1"}:{issuer.server_port}/jwks',
       'VGI_SIGNING_KEY':secrets.token_hex(32),'VGI_WORKER_SQLITE_PATH':temporary+'/sdk.sqlite',
       'TRANSIT_SNAPSHOT_BACKEND':'shared'}
  peers=[]
  if docker:
   # An image's public samples work without mounting a checkout or any credentials.
   args=['docker','run','--rm','-d','-p','127.0.0.1::8000']
   if sys.platform != 'darwin':args+=['--add-host','host.docker.internal:host-gateway']
   for k in ['VGI_ORCHARD_HOSTED','VGI_JWT_ISSUER','VGI_JWT_AUDIENCE','VGI_JWT_JWKS_URI','VGI_SIGNING_KEY']:args+=['-e',k]
   container=subprocess.check_output(args+[repo+':orchard-test'],text=True,env=env).strip();containers.append(container)
   address=subprocess.check_output(['docker','port',container,'8000/tcp'],text=True).strip();peers=['http://'+address]
  else:
   fixture=subprocess.Popen(['bun','run','test/fixture_env.ts'],cwd=root,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
   processes.append(fixture);line=fixture.stdout.readline();fixture_env=json.loads(line);env.update(fixture_env)
   for i in range(2):
    number=port();peer_env={**env,'GTFS_SNAPSHOT_DB':temporary+f'/peer-{i}.sqlite','TRANSIT_SNAPSHOT_DB':temporary+f'/peer-{i}.sqlite'}
    proc=subprocess.Popen([str(root/'bin'/f'{repo}-worker'),'--http','--host','127.0.0.1','--port',str(number)],cwd=root,env=peer_env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
    processes.append(proc);peers.append(f'http://127.0.0.1:{number}')
  for peer in peers:
   for attempt in range(120):
    try:
     if request(peer+'/health','HEAD')==200:break
    except (OSError,urllib.error.URLError):pass
    time.sleep(.25)
   else:raise RuntimeError('worker did not become healthy')
   assert request(peer+'/health')==401
   assert request(peer+'/health',credential=token(aud='wrong'))==401
   assert request(peer+'/health',credential=token(exp=int(time.time())-300))==401
   assert request(peer+'/health',credential=token())==200
  # Alternating proxy proves cursor continuations can run on another process.
  class Proxy(BaseHTTPRequestHandler):
   protocol_version='HTTP/1.1';counter=0;lock=threading.Lock()
   def forward(self):
    with Proxy.lock:index=Proxy.counter%len(peers);Proxy.counter+=1
    headers={k:v for k,v in self.headers.items() if k.lower() not in ['host','connection','transfer-encoding','content-length']}
    body=self.rfile.read(int(self.headers.get('Content-Length','0'))) if self.command=='POST' else None
    req=urllib.request.Request(peers[index]+self.path,data=body,headers=headers,method=self.command)
    try:reply=urllib.request.urlopen(req,timeout=120)
    except urllib.error.HTTPError as error:reply=error
    payload=reply.read();self.send_response(reply.status)
    for k,v in reply.headers.items():
     if k.lower() not in ['content-length','transfer-encoding','connection']:self.send_header(k,v)
    self.send_header('Content-Length',str(len(payload)));self.end_headers()
    if self.command!='HEAD':self.wfile.write(payload)
    reply.close()
   do_GET=forward;do_POST=forward;do_HEAD=forward;do_OPTIONS=forward
   def log_message(self,*args):pass
  proxy=ThreadingHTTPServer(('127.0.0.1',0),Proxy);threading.Thread(target=proxy.serve_forever,daemon=True).start()
  location=f'http://127.0.0.1:{proxy.server_port}'
  con=duckdb.connect();con.execute('CREATE EXTENSION REPOSITORY IF NOT EXISTS query.farm');con.execute('INSTALL AND LOAD vgi FROM query.farm');con.execute('INSTALL AND LOAD httpfs')
  con.execute(f"ATTACH '{cat}' (TYPE vgi, LOCATION '{location}', bearer_token '{token()}')")
  schedule="'sample:schedule'" if cat=='gtfs' else f"'{config['schedule']}', source := 'sample:schedule'"
  realtime="'sample:realtime'" if cat=='gtfs' else f"'{config['realtime']}', source := 'sample:realtime'"
  assert con.execute(f'SELECT count(*) FROM {cat}.main.stops({schedule})').fetchone()==(2,)
  assert con.execute(f'SELECT count(*) FROM {cat}.main.arrivals({realtime})').fetchone()==(3,)
  for case in json.loads((root/'test/commuter_cases.json').read_text()):
   assert [list(row) for row in con.execute(case['sql']).fetchall()]==case['rows'], case['name']
  assert con.execute("SELECT route_id,status,active_alert_count FROM mta.main.subway_status(source := 'sample:subway-status', as_of := 1796580000, route_id := 'A')").fetchone()==('A','Delays',2)
  if not docker:
   source="'@schedule'" if cat=='gtfs' else f"'{config['schedule']}'"
   for _ in range(3):
    assert con.execute(f'SELECT count(*),max(stop_sequence) FROM {cat}.main.stop_times({source})').fetchone()==(5005,5005)
   # Early LIMIT abandons a cursor; subsequent queries must remain correct.
   assert len(con.execute(f'SELECT * FROM {cat}.main.stop_times({source}) LIMIT 1').fetchall())==1
  for source in ['/etc/passwd','http://127.0.0.1/feed.zip','http://169.254.169.254/']:
   args=f"'{source}'" if cat=='gtfs' else f"'{config['schedule']}', source := '{source}'"
   try:con.execute(f'SELECT count(*) FROM {cat}.main.stops({args})').fetchall()
   except duckdb.Error as error:assert 'operator-approved' in str(error) or 'official feed IDs' in str(error)
   else:raise AssertionError('hosted worker accepted arbitrary source')
   try:con.execute(f"SELECT count(*) FROM mta.main.subway_status(source := '{source}')").fetchall()
   except duckdb.Error as error:assert 'official feed IDs' in str(error)
   else:raise AssertionError('hosted subway status accepted arbitrary source')
  if not docker:
   from concurrent.futures import ThreadPoolExecutor
   def concurrent_scan(_):
    other=duckdb.connect();other.execute('LOAD vgi FROM query.farm');other.execute('LOAD httpfs')
    try:
     other.execute(f"ATTACH '{cat}' (TYPE vgi, LOCATION '{location}', bearer_token '{token()}')")
     return other.execute(f'SELECT count(*) FROM {cat}.main.stop_times({source})').fetchone()[0]
    finally:other.close()
   # The source-rejection loop above deliberately used hostile URLs; restore the approved source.
   source="'@schedule'" if cat=='gtfs' else f"'{config['schedule']}'"
   with ThreadPoolExecutor(max_workers=4) as pool:assert list(pool.map(concurrent_scan,range(4)))==[5005]*4
  con.close()
  report={'status':'passed','mode':'docker-hosted' if docker else 'two-worker-hosted','engine':'duckdb','engine_version':'2.0.1','authentication':'ephemeral ES256 fixture issuer','peers':len(peers),'checks':['health','missing-pass','wrong-audience','expired-pass','valid-pass','schedule-sql','realtime-sql','commuter-sql','source-restrictions','subway-status-sql','subway-status-source-restrictions']+([] if docker else ['cross-worker-batches','early-limit','four-parallel-scans'])}
  out=root/'validation';out.mkdir(exist_ok=True);(out/('docker.json' if docker else 'hosted.json')).write_text(json.dumps(report,indent=2)+'\n');print(json.dumps(report))
 finally:
  if proxy:proxy.shutdown()
  issuer.shutdown()
  for process in reversed(processes):
   process.terminate()
   try:process.wait(timeout=5)
   except subprocess.TimeoutExpired:process.kill();process.wait()
  for container in containers:subprocess.run(['docker','stop',container],stdout=subprocess.DEVNULL,check=True)
