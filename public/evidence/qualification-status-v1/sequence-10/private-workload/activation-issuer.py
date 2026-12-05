"""Operator-side signing service for this qualification; loopback transport only."""
from pathlib import Path
from datetime import datetime,timezone,timedelta
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import base64,json,os,threading,urllib.parse,sys,sqlite3
from contextlib import closing
from cryptography.hazmat.primitives import serialization,hashes
from cryptography.hazmat.primitives.asymmetric import ec
from mfenx_gate.receipt import canonical,parse,sha256,ReceiptError
from mfenx_gate.activation import sign_activation,SCHEMA
from mfenx_gate.encrypted import assemble_encrypted_deployment_policy,ENROLLED_ENCRYPTED_SCHEMA,ENROLLED_ENCRYPTED_DOMAIN,EncryptedPolicy
R=Path(__file__).resolve().parent;A=Path.home()/'.config/mfenx/authorities/private-confidential-20261117'
LOCK=threading.RLock();STATE=R/'controller-state.json';AUDIT=R/'controller-audit.sqlite'
def audit_record(kind,body):
 with closing(sqlite3.connect(AUDIT,timeout=5)) as db,db:
  AUDIT.chmod(0o600);db.execute('PRAGMA wal_autocheckpoint=0')
  db.execute('PRAGMA synchronous='+('NORMAL' if kind=='activation-issued' else 'FULL'))
  db.execute('CREATE TABLE IF NOT EXISTS decisions(sequence INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,epoch INTEGER NOT NULL,body BLOB NOT NULL)')
  db.execute('CREATE TABLE IF NOT EXISTS sessions(epoch INTEGER NOT NULL,recipient TEXT NOT NULL,statement BLOB NOT NULL,PRIMARY KEY(epoch,recipient))')
  if kind=='activation-issued':
   recipient=body['statement']['recipient_session']
   if db.execute('SELECT 1 FROM sessions WHERE epoch=? AND recipient=?',(body['epoch'],recipient)).fetchone() is None:
    db.execute('PRAGMA synchronous=FULL')
    db.execute('INSERT INTO sessions VALUES(?,?,?)',(body['epoch'],recipient,canonical(body)))
  db.execute('INSERT INTO decisions(kind,epoch,body) VALUES(?,?,?)',(kind,body['epoch'],canonical(body)))

def checkpoints():
 while True:
  __import__('time').sleep(5)
  try:
   with closing(sqlite3.connect(AUDIT,timeout=1)) as db:db.execute('PRAGMA wal_checkpoint(PASSIVE)')
  except sqlite3.Error:pass
def epoch_floor():
 if not AUDIT.exists():return 0
 with closing(sqlite3.connect(AUDIT,timeout=5)) as db:
  return db.execute('SELECT COALESCE(MAX(epoch),0) FROM decisions').fetchone()[0]
def read_state():
 value=json.loads(STATE.read_bytes())
 if value['epoch']<epoch_floor():raise ReceiptError('operator state requires recovery above the retained audit epoch')
 return value
def write_state(value):
 temporary=STATE.with_suffix('.new');temporary.write_bytes(canonical(value));temporary.chmod(0o600)
 with temporary.open('rb') as handle:os.fsync(handle.fileno())
 os.replace(temporary,STATE)
 directory=os.open(STATE.parent,os.O_RDONLY|os.O_DIRECTORY)
 try:os.fsync(directory)
 finally:os.close(directory)
def publish(epoch,lifetime_seconds=240,boot_session=None,policy_role=None,enrollment=None):
 with LOCK:
  previous=json.loads(STATE.read_bytes()) if STATE.exists() else {'epoch':0}
  previous['epoch']=max(previous['epoch'],epoch_floor())
  if epoch<=previous['epoch']:raise ReceiptError('operator policy epoch must increase')
  now=datetime.now(timezone.utc)
  wrapper=parse((R/'wrapper-template.json').read_bytes());wrapper['admission'].update(epoch=epoch,expires_at=(now+timedelta(seconds=lifetime_seconds)).strftime('%Y-%m-%dT%H:%M:%SZ'))
  certificate=(previous.get('enrollment') or parse((R/'owner-enrollment.json').read_bytes())) if enrollment is None else enrollment
  policy_role=policy_role or previous.get('policy_role','policy')
  body={'schema':ENROLLED_ENCRYPTED_SCHEMA,'enrollment_sha256':sha256(canonical(certificate)),'policy':wrapper}
  if policy_role not in ('policy','policy-rotated'):raise ReceiptError('unknown policy role')
  signature=serialization.load_pem_private_key((A/(policy_role+'-private.pem')).read_bytes(),None).sign(ENROLLED_ENCRYPTED_DOMAIN+canonical(body),ec.ECDSA(hashes.SHA256()))
  signed=assemble_encrypted_deployment_policy(body,signature)
  state={'epoch':epoch,'enabled':True,'boot_session':boot_session or previous.get('boot_session'),
   'signed_policy_base64':base64.b64encode(signed).decode(),'wrapper_sha256':sha256(canonical(wrapper)),
   'expires_at':wrapper['admission']['expires_at'],'scope':wrapper['admission']['scope'],
   'model_sha256':parse((R/'encrypted-packet/descriptor.json').read_bytes())['context']['model_sha256'],
   'receipt_sha256':sha256((R/'encrypted-packet/release-receipt.json').read_bytes()),'policy_role':policy_role,'enrollment':certificate}
  audit_record('policy-issued',{'epoch':epoch,'wrapper_sha256':state['wrapper_sha256'],'boot_session':state['boot_session'],'expires_at':state['expires_at']})
  write_state(state);return state
class Handler(BaseHTTPRequestHandler):
 def do_GET(self):
  try:
   with LOCK:
    state=read_state()
    now=datetime.now(timezone.utc);end=datetime.fromisoformat(state['expires_at'].replace('Z','+00:00'))
    if not state['enabled'] or now>=end or not state['boot_session']:raise ReceiptError('operator activation is not current')
    path=urllib.parse.urlsplit(self.path)
    if path.path=='/policy':
     if path.query:raise ReceiptError('unexpected policy query')
     raw=base64.b64decode(state['signed_policy_base64'],validate=True)
    elif path.path=='/activate':
     query=urllib.parse.parse_qs(path.query,strict_parsing=True)
     if set(query)!={'challenge','recipient_session'} or any(len(v)!=1 for v in query.values()):raise ReceiptError('invalid activation query')
     challenge=query['challenge'][0];session=query['recipient_session'][0]
     if len(challenge)!=64 or any(c not in '0123456789abcdef' for c in challenge):raise ReceiptError('invalid challenge')
     approved={state['boot_session']}|{sha256((state['boot_session']+':gateway:'+str(i)).encode())[7:] for i in range(4)}
     if session not in approved:raise ReceiptError('recipient session not approved')
     body={'schema':SCHEMA,'deployment':'private-forecast-cgpu','recipient_session':session,'challenge':challenge,
       'operation':'infer','scope':state['scope'],'model_sha256':state['model_sha256'],'receipt_sha256':state['receipt_sha256'],
       'policy_sha256':state['wrapper_sha256'],'issued_at':now.strftime('%Y-%m-%dT%H:%M:%SZ'),'expires_at':min(end,now+timedelta(seconds=8)).strftime('%Y-%m-%dT%H:%M:%SZ')}
     raw=sign_activation(body,(A/'activation-private.pem').read_bytes())
     audit_record('activation-issued',{'epoch':state['epoch'],'grant_sha256':sha256(raw),'statement':body})
    else:self.send_error(404);return
   self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
  except Exception:self.send_error(403)
 def log_message(*args):pass
if __name__=='__main__':
 if not STATE.exists():write_state({'epoch':0,'enabled':False,'boot_session':None})
 # Keep WAL open across requests; FULL commits remain durable without repeated
 # journal creation and deletion on the operator's storage device.
 keeper=sqlite3.connect(AUDIT,check_same_thread=False)
 AUDIT.chmod(0o600);keeper.execute('PRAGMA journal_mode=WAL');keeper.execute('PRAGMA synchronous=FULL')
 keeper.execute('CREATE TABLE IF NOT EXISTS decisions(sequence INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,epoch INTEGER NOT NULL,body BLOB NOT NULL)');keeper.execute('CREATE INDEX IF NOT EXISTS decision_epochs ON decisions(epoch)');keeper.commit()
 threading.Thread(target=checkpoints,daemon=True).start()
 ThreadingHTTPServer(('127.0.0.1',22600),Handler).serve_forever()
