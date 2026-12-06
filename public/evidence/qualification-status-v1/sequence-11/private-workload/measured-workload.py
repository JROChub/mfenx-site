"""Measured private-model serving qualification over the production gateway.

The immutable image fixes artifacts and authority roots. Control requests are
owner-signed, nonce-bound and limited to named qualification operations. Model
keys, TLS private keys and access tokens are never returned by this service.
"""
from pathlib import Path
from datetime import datetime,timezone,timedelta
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import base64,copy,hashlib,hmac,json,os,re,secrets,shutil,signal,sqlite3,subprocess,sys,threading,time,urllib.request
from cryptography import x509
from cryptography.x509.oid import NameOID
from cryptography.hazmat.primitives import hashes,serialization
from cryptography.hazmat.primitives.asymmetric import ec,rsa
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from mfenx_gate import __version__
from mfenx_gate.receipt import canonical,parse,sha256,ReceiptError,read_regular,verify_receipt
from mfenx_gate.encrypted import _signed_encrypted_policy,admit_enrolled_encrypted_model,Descriptor
from mfenx_gate.enrollment import CustomerRegistry
from mfenx_gate.activation import verify_activation,NoRedirect
from mfenx_gate.trustee import retrieve_key

ROOT=Path('/opt/mfenx/private')
RUN=Path('/run/mfenx-private')
CGROUP=Path('/sys/fs/cgroup/mfenx')
CONTROL_DOMAIN=b'MFENX-PRIVATE-CONTROL-V1\n'
REPORT_DOMAIN=b'MFENX-PRIVATE-OBSERVATION-V1\n'
SESSION=secrets.token_hex(32)
LOCK=threading.RLock()
STATE={'state':'INITIALIZING','sdk_version':__version__,'boot_session':SESSION}
EVIDENCE={}
NONCES={}
CHILDREN={}
REPORT_KEY=None
CFG=None
REGISTRY=None


def encode(value):
    raw=json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False).encode('ascii')
    if len(raw)>256*1024:raise ReceiptError('observation exceeds limit')
    return raw


def token(raw):
    matches=re.findall(rb'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+',raw)
    if len(matches)!=1:raise ReceiptError('native appraisal returned ambiguous token')
    return matches[0].decode('ascii')


def client(*args,timeout=45):
    command=[CFG['client_path'],'--url',CFG['broker_url'],'--cert-file',str(ROOT/'broker-ca.pem'),*map(str,args)]
    return subprocess.run(command,stdin=subprocess.DEVNULL,capture_output=True,timeout=timeout,
        env={'PATH':os.defpath,'LANG':'C.UTF-8','RUST_LOG':'off'})


def session_id(index):return sha256((SESSION+':gateway:'+str(index)).encode())[7:]


def fetch_signed_policy():
    opener=urllib.request.build_opener(NoRedirect)
    with opener.open(CFG['controller_url']+'/policy',timeout=3) as response:
        if response.status!=200:raise ReceiptError('owner policy unavailable')
        raw=response.read(65537)
    if len(raw)>65536:raise ReceiptError('owner policy exceeds input limit')
    wrapper,identity=_signed_encrypted_policy(REGISTRY,raw,(ROOT/'issuer-public.der').read_bytes())
    value=parse(canonical(parse(raw)['policy']));inner=value['admission'];inner.pop('epoch');inner.pop('expires_at')
    if sha256(canonical(value))!=CFG['wrapper_template_sha256']:
        raise ReceiptError('owner policy differs from measured delivery configuration')
    return raw,wrapper


def require_activation(wrapper,receipt):
    challenge=secrets.token_hex(32)
    context={'deployment':CFG['deployment'],'recipient_session':SESSION,'scope':wrapper.admission.scope,
        'model_sha256':receipt['statement']['artifact']['sha256'],
        'receipt_sha256':sha256((ROOT/'release-receipt.json').read_bytes()),'policy_sha256':wrapper.digest}
    url=CFG['controller_url']+'/activate?challenge='+challenge+'&recipient_session='+SESSION
    with urllib.request.build_opener(NoRedirect).open(url,timeout=3) as response:
        if response.status!=200:raise ReceiptError('activation denied')
        raw=response.read(16385)
    verify_activation(raw,(ROOT/'activation-public.der').read_bytes(),
        expected_public_key_sha256=CFG['activation_public_sha256'],context=context,challenge=challenge,
        policy_expires_at=wrapper.admission.expires_at)


def launch_gateway(index,signed,wrapper,key):
    previous=CHILDREN.get(index)
    if previous and previous.poll() is None:raise ReceiptError('gateway already active')
    directory=RUN/('gateway-'+str(index));directory.mkdir(mode=0o700,exist_ok=True)
    identifier=session_id(index)
    bearer=HKDF(algorithm=hashes.SHA256(),length=32,salt=(identifier+'|'+wrapper.digest).encode(),info=b'mfenx:private-serving-bearer:v1').derive(key)
    (directory/'token').write_text(base64.urlsafe_b64encode(bearer).decode().rstrip('='));(directory/'token').chmod(0o600)
    (directory/'policy.json').write_bytes(signed)
    config={'url':CFG['controller_url']+'/activate','deployment':CFG['deployment'],'recipient_session':identifier,
        'public_key':str(ROOT/'activation-public.der'),'public_key_sha256':CFG['activation_public_sha256']}
    (directory/'activation.json').write_bytes(canonical(config))
    command=[sys.executable,'-I',str(ROOT/'serving_gateway.py'),'--receipt',str(ROOT/'release-receipt.json'),
        '--trusted-public-key',str(ROOT/'issuer-public.der'),'--model',str(ROOT/'model.enc'),
        '--policy',str(directory/'policy.json'),'--expected-policy-sha256',sha256(signed),
        '--encrypted-descriptor',str(ROOT/'descriptor.json'),'--trustee-client',CFG['client_path'],
        '--broker-ca',str(ROOT/'broker-ca.pem'),'--customer-registry',str(RUN/'registry.json'),
        '--state',str(directory/'serving.sqlite'),'--access-token-file',str(directory/'token'),
        '--activation-authority',str(directory/'activation.json'),'--tls-certificate',str(RUN/'tls.pem'),
        '--tls-private-key',str(RUN/'tls-key.pem'),'--host','127.0.0.1','--port',str(22610+index),
        '--startup-seconds','120','--request-seconds','10']
    group=CGROUP/('gateway-'+str(index))
    if (group/'cgroup.kill').exists() and previous and previous.poll() is not None:
        (group/'cgroup.kill').write_text('1')
    group.mkdir(exist_ok=True)
    for name,value in [('memory.max',str(2*1024**3)),('memory.swap.max','0'),('pids.max','64'),('cpu.max','100000 100000')]:
        (group/name).write_text(value)
    launcher='import os,resource,sys;open(sys.argv[1],"w").write(str(os.getpid()));resource.setrlimit(resource.RLIMIT_CORE,(0,0));resource.setrlimit(resource.RLIMIT_CPU,(180,181));os.execv(sys.argv[2],sys.argv[2:])'
    log=(directory/'gateway.log').open('ab',buffering=0)
    process=subprocess.Popen([sys.executable,'-I','-c',launcher,str(group/'cgroup.procs'),*command],
        stdin=subprocess.DEVNULL,stdout=log,stderr=log,start_new_session=True,
        env={'PATH':os.defpath,'LANG':'C.UTF-8','LD_LIBRARY_PATH':os.environ.get('LD_LIBRARY_PATH','')})
    log.close();CHILDREN[index]=process


def start():
    global REPORT_KEY
    signed,wrapper=fetch_signed_policy()
    receipt=verify_receipt((ROOT/'release-receipt.json').read_bytes(),(ROOT/'issuer-public.der').read_bytes(),
        expected_contract_digest=wrapper.admission.contract_sha256)['receipt']
    require_activation(wrapper,receipt)
    model=admit_enrolled_encrypted_model(registry=REGISTRY,signed_policy=signed,policy=wrapper,
        descriptor=(ROOT/'descriptor.json').read_bytes(),ciphertext=ROOT/'model.enc',
        receipt=(ROOT/'release-receipt.json').read_bytes(),trusted_public_key=(ROOT/'issuer-public.der').read_bytes(),
        trustee_client=Path(CFG['client_path']),broker_ca=ROOT/'broker-ca.pem')
    key=retrieve_key(wrapper,resource=Descriptor.from_bytes((ROOT/'descriptor.json').read_bytes(),expected_sha256=wrapper.descriptor_sha256).context['resource'],
        client=Path(CFG['client_path']),ca=ROOT/'broker-ca.pem')
    REPORT_KEY=HKDF(algorithm=hashes.SHA256(),length=32,salt=SESSION.encode(),info=b'mfenx:private-observation:v1').derive(key)
    subprocess.run(['/usr/bin/nvidia-smi','conf-compute','--set-gpus-ready-state','1'],check=True,capture_output=True,timeout=10)
    for index in range(4):launch_gateway(index,signed,wrapper,key)
    del key,model
    STATE.update(state='GATEWAYS_STARTING',policy_sha256=wrapper.digest,model_sha256=receipt['statement']['artifact']['sha256'])


def recipient_tests():
    directory=RUN/'recipient-test';directory.mkdir(mode=0o700,exist_ok=True)
    for name in ('a','b'):
        private=rsa.generate_private_key(public_exponent=65537,key_size=2048)
        (directory/(name+'.pem')).write_bytes(private.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.TraditionalOpenSSL,serialization.NoEncryption()))
        (directory/(name+'.pem')).chmod(0o600)
    attested=client('attest','--tee-key-file',directory/'a.pem')
    if attested.returncode:raise ReceiptError('fresh recipient attestation failed')
    text=token(attested.stdout);(directory/'token.jwt').write_text(text);(directory/'token.jwt').chmod(0o600)
    expiry=json.loads(base64.urlsafe_b64decode(text.split('.')[1]+'='*(-len(text.split('.')[1])%4))).get('exp')
    if type(expiry) is not int or not 15<expiry-time.time()<=300:raise ReceiptError('recipient token is not fresh enough for the controlled comparison')
    resource=parse((ROOT/'descriptor.json').read_bytes())['context']['resource']
    good=client('get-resource','--path',resource,'--tee-key-file',directory/'a.pem','--attestation-token',directory/'token.jwt')
    if good.returncode:raise ReceiptError('attested recipient positive control failed')
    raw=base64.b64decode(good.stdout.strip(),validate=True)
    if len(raw)!=32:raise ReceiptError('recipient control did not return a model key')
    key_digest=sha256(raw);del raw
    bad=client('get-resource','--path',resource,'--tee-key-file',directory/'b.pem','--attestation-token',directory/'token.jwt')
    if bad.returncode==0 or bad.stdout.strip():raise ReceiptError('wrong recipient obtained output')
    other=client('get-resource','--path',resource+'-unauthorized','--tee-key-file',directory/'a.pem','--attestation-token',directory/'token.jwt')
    if other.returncode==0 or other.stdout.strip():raise ReceiptError('unapproved resource obtained output')
    repeated=client('get-resource','--path',resource,'--tee-key-file',directory/'a.pem','--attestation-token',directory/'token.jwt')
    if repeated.returncode or sha256(base64.b64decode(repeated.stdout.strip(),validate=True))!=key_digest or time.time()>=expiry:
        raise ReceiptError('recipient comparison lost its unexpired positive control')
    STATE['recipient_tests']={'correct_recipient_key_sha256':key_digest,'wrong_recipient_denied':True,'wrong_resource_denied':True,
        'token_exp':expiry}


def expired_token_test():
    directory=RUN/'recipient-test';resource=parse((ROOT/'descriptor.json').read_bytes())['context']['resource']
    expiry=STATE['recipient_tests']['token_exp']
    if time.time()<=expiry:raise ReceiptError('recipient token has not expired')
    old=client('get-resource','--path',resource,'--tee-key-file',directory/'a.pem','--attestation-token',directory/'token.jwt')
    if old.returncode==0 or old.stdout.strip():raise ReceiptError('expired recipient token obtained output')
    fresh=client('get-resource','--path',resource)
    if fresh.returncode:raise ReceiptError('fresh recipient control denied while testing expired token')
    if sha256(base64.b64decode(fresh.stdout.strip(),validate=True))!=STATE['recipient_tests']['correct_recipient_key_sha256']:
        raise ReceiptError('fresh control returned a different key')
    STATE['expired_token_denied_with_fresh_positive_control']=True


def aead_tests():
    signed,wrapper=fetch_signed_policy()
    d=Descriptor.from_bytes((ROOT/'descriptor.json').read_bytes(),expected_sha256=wrapper.descriptor_sha256)
    data=d.acquire(ROOT/'model.enc');key=retrieve_key(wrapper,resource=d.context['resource'],client=Path(CFG['client_path']),ca=ROOT/'broker-ca.pem')
    from dataclasses import replace
    mutated=data[:-1]+bytes([data[-1]^1])
    for descriptor,payload,secret in [(replace(d,ciphertext_sha256=sha256(mutated)),mutated,key),(d,data,bytes([key[0]^1])+key[1:])]:
        try:descriptor.decrypt(payload,secret)
        except ReceiptError as error:
            if str(error)!='encrypted model authentication failed':raise
        else:raise ReceiptError('controlled AEAD corruption was accepted')
    del key
    STATE['aead_faults_denied']=2



def evaluate(duration_seconds=0):
    import http.client,ssl
    import numpy as np
    from concurrent.futures import ThreadPoolExecutor
    if type(duration_seconds) is not int or not 0<=duration_seconds<=180:
        raise ReceiptError('benchmark duration outside the approved range')
    with np.load(ROOT/'dataset.npz',allow_pickle=False) as data:inputs=data['inputs'];labels=data['labels']
    expected=parse((ROOT/'expected.json').read_bytes());context=ssl.create_default_context(cafile=str(RUN/'tls.pem'))
    failures=threading.Event();start=time.monotonic_ns();deadline=start+duration_seconds*1000000000
    def worker(index):
        bearer=(RUN/('gateway-'+str(index))/'token').read_text();latencies=[];decisions=[];counter=0
        assignments=list(range(index,len(inputs),4))
        while not failures.is_set():
            if duration_seconds:
                if time.monotonic_ns()>=deadline:break
                row=(counter*4+index)%len(inputs)
            else:
                if counter>=len(assignments):break
                row=assignments[counter]
            connection=http.client.HTTPSConnection('127.0.0.1',22610+index,context=context,timeout=12)
            try:
                before=time.monotonic_ns()
                payload=encode({'inputs':{expected['input_name']:inputs[row:row+1].tolist()}})
                connection.request('POST','/v1/infer',payload,{'Content-Type':'application/json','Authorization':'Bearer '+bearer})
                response=connection.getresponse();raw=response.read(256*1024+1)
                if response.status!=200 or len(raw)>256*1024:raise ReceiptError('private gateway denied benchmark inference')
                result=json.loads(raw)
                if result['model_sha256']!=STATE['model_sha256'] or result['gate_version']!=__version__ or result['output_devices']!=['cuda']:
                    raise ReceiptError('private benchmark did not execute the admitted CUDA model')
                latencies.append(time.monotonic_ns()-before)
                decisions.append((row,int(np.argmax(result['outputs'][0]))))
            except Exception:
                failures.set();raise
            finally:connection.close()
            counter+=1
        return {'index':index,'calls':counter,'decisions':decisions,'latencies':latencies}
    with ThreadPoolExecutor(max_workers=4) as pool:results=list(pool.map(worker,range(4)))
    elapsed=time.monotonic_ns()-start;latencies=sorted(v for item in results for v in item['latencies'])
    if not latencies:raise ReceiptError('private benchmark performed no inference')
    if not duration_seconds:
        ordered=sorted(pair for item in results for pair in item['decisions'])
        if [row for row,pred in ordered]!=list(range(len(inputs))):raise ReceiptError('private replay coverage is incomplete')
        predictions=[pred for row,pred in ordered]
        digest=sha256(json.dumps(predictions,separators=(',',':'),ensure_ascii=True).encode())
        if digest!=expected['predictions_sha256']:raise ReceiptError('private GPU predictions differ from the approved CPU reference')
        STATE['complete_evaluation']={'samples':len(predictions),'correct':sum(pred==int(label) for pred,label in zip(predictions,labels)),'predictions_sha256':digest,'elapsed_nanoseconds':elapsed,'concurrent_gateways':4}
    else:
        reference=np.frombuffer((ROOT/'reference-decisions.bin').read_bytes(),dtype='<u4')
        if len(reference)!=len(inputs) or any(pred!=int(reference[row]) for item in results for row,pred in item['decisions']):
            raise ReceiptError('sustained inference differed from approved decisions')
        STATE['sustained_serving']={'duration_nanoseconds':elapsed,'requested_duration_seconds':duration_seconds,'requests':len(latencies),'per_gateway_requests':[item['calls'] for item in results],'p50_latency_nanoseconds':latencies[(len(latencies)-1)//2],'p95_latency_nanoseconds':latencies[__import__('math').ceil(.95*(len(latencies)-1))],'maximum_latency_nanoseconds':latencies[-1],'concurrent_gateways':4,'output_devices':['cuda'],'model_bytes':(ROOT/'model.enc').stat().st_size-16}
    STATE['state']='SERVING_VALIDATED'


def pause_next_request(index):
    if type(index) is not int or not 0<=index<4:raise ReceiptError('invalid gateway index')
    process=CHILDREN[index]
    if process.poll() is not None:raise ReceiptError('gateway is not running')
    def pause():
        descriptor=os.pidfd_open(process.pid)
        try:
            until=time.monotonic()+15
            while time.monotonic()<until and process.poll() is None:
                path=Path('/proc')/str(process.pid)/'task'/str(process.pid)/'children'
                if path.exists() and path.read_text().strip():
                    signal.pidfd_send_signal(descriptor,signal.SIGSTOP)
                    try:code=process.wait(timeout=15)
                    except subprocess.TimeoutExpired:
                        signal.pidfd_send_signal(descriptor,signal.SIGKILL);raise ReceiptError('independent request watchdog did not terminate stopped gateway')
                    if code!=-signal.SIGKILL:raise ReceiptError('stopped gateway did not exit by the watchdog')
                    STATE['independent_deadline_observation']={'gateway':index,'exit_code':code,'pidfd_bound':True,'stopped_parent_terminated':True};return
                time.sleep(.001)
            raise ReceiptError('no supervised request appeared within the control window')
        except Exception as error:STATE['independent_deadline_observation']={'error':type(error).__name__}
        finally:os.close(descriptor)
    threading.Thread(target=pause,daemon=True).start()

def resource_tests():
    group=CGROUP/'resource-probe';group.mkdir(exist_ok=True)
    for name,value in [('memory.max',str(64*1024**2)),('memory.swap.max','0'),('pids.max','16')]:(group/name).write_text(value)
    launcher='import os,resource,sys;open(sys.argv[1],"w").write(str(os.getpid()));resource.setrlimit(resource.RLIMIT_CORE,(0,0));x=bytearray(256*1024**2);print(len(x))'
    before=(group/'memory.events').read_text();result=subprocess.run([sys.executable,'-I','-c',launcher,str(group/'cgroup.procs')],capture_output=True,timeout=10)
    after=(group/'memory.events').read_text()
    old=dict(line.split() for line in before.splitlines());new=dict(line.split() for line in after.splitlines())
    if result.returncode!=-9 or int(new['oom_kill'])<=int(old['oom_kill']):raise ReceiptError('kernel memory limit was not observed')
    code='import resource;resource.setrlimit(resource.RLIMIT_CORE,(0,0));resource.setrlimit(resource.RLIMIT_CPU,(1,2))\nwhile True:pass'
    cpu=subprocess.run([sys.executable,'-I','-c',code],capture_output=True,timeout=5)
    if cpu.returncode not in (-signal.SIGXCPU,-signal.SIGKILL):raise ReceiptError('kernel CPU limit was not observed')
    STATE['resource_tests']={'oom_kills':int(new['oom_kill'])-int(old['oom_kill']),'memory_probe_exit':result.returncode,'cpu_probe_exit':cpu.returncode}


def bootstrap():
    global CFG,REGISTRY
    try:
        RUN.mkdir(mode=0o700,exist_ok=True)
        CFG=parse(read_regular(ROOT/'configuration.json',65536))
        for name,record in CFG['inputs'].items():
            path=ROOT/name
            if path.stat().st_size!=record['bytes'] or sha256(read_regular(path,70*1024**2))!=record['sha256']:raise ReceiptError('measured workload input mismatch')
        shutil.copytree(ROOT/'registry-seed',RUN/'registry',dirs_exist_ok=True);(RUN/'registry').chmod(0o700)
        config={'directory':str(RUN/'registry'),'root_public':str(ROOT/'owner-public.der'),'root_sha256':CFG['owner_public_sha256'],'tenant':CFG['tenant'],'deployment':CFG['deployment']}
        (RUN/'registry.json').write_bytes(canonical(config))
        REGISTRY=CustomerRegistry(RUN/'registry',root_public=(ROOT/'owner-public.der').read_bytes(),expected_root_sha256=CFG['owner_public_sha256'],tenant=CFG['tenant'],deployment=CFG['deployment'])
        key=ec.generate_private_key(ec.SECP256R1());now=datetime.now(timezone.utc);name=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'localhost')])
        certificate=x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(minutes=1)).not_valid_after(now+timedelta(days=1)).add_extension(x509.BasicConstraints(ca=True,path_length=0),critical=True).add_extension(x509.SubjectAlternativeName([x509.DNSName('localhost'),x509.IPAddress(__import__('ipaddress').ip_address('127.0.0.1'))]),critical=False).sign(key,hashes.SHA256())
        (RUN/'tls.pem').write_bytes(certificate.public_bytes(serialization.Encoding.PEM));(RUN/'tls-key.pem').write_bytes(key.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()));(RUN/'tls-key.pem').chmod(0o600)
        for attempt in range(10):
            try:
                attested=client('attest')
                if attested.returncode:raise ReceiptError('native appraisal unavailable')
                with open('/sys/kernel/security/tpm0/binary_bios_measurements','rb') as handle:events=handle.read(4*1024**2+1)
                if len(events)>4*1024**2:raise ReceiptError('boot transcript exceeds limit')
                EVIDENCE.update(appraisal_token=token(attested.stdout),tpm_eventlog_base64=base64.b64encode(events).decode(),configuration_sha256=sha256((ROOT/'configuration.json').read_bytes()),boot_session=SESSION)
                STATE['state']='AWAITING_OPERATOR_ACTIVATION';return
            except (OSError,ReceiptError,subprocess.TimeoutExpired):time.sleep(1)
        raise ReceiptError('hardware appraisal unavailable')
    except Exception as error:
        STATE.update(state='DENIED',stage='bootstrap',error_type=type(error).__name__)
        print('MFENX_PRIVATE_BOOT_DENIED',type(error).__name__,str(error)[:256],flush=True)


def observation(challenge):
    with LOCK:
        result={**STATE,'challenge':challenge,'configuration_sha256':sha256((ROOT/'configuration.json').read_bytes()),'tls_certificate_pem':(RUN/'tls.pem').read_text() if (RUN/'tls.pem').exists() else None,'gateways':[]}
        for index,process in sorted(CHILDREN.items()):
            item={'index':index,'pid':process.pid,'exit_code':process.poll(),'recipient_session':session_id(index),'port':22610+index,'audit':{}}
            path=RUN/('gateway-'+str(index))/'serving.sqlite'
            if path.exists():
                with sqlite3.connect(path) as db:
                    if db.execute("SELECT 1 FROM sqlite_master WHERE name='admission_audit'").fetchone():
                        item['audit']={event:count for event,count in db.execute('SELECT event,COUNT(*) FROM admission_audit GROUP BY event')}
            log=RUN/('gateway-'+str(index))/'gateway.log'
            item['startup_events']=[]
            if log.exists():
                with log.open('rb') as handle:
                    handle.seek(max(0,log.stat().st_size-4096))
                    for line in handle.read(4096).splitlines():
                        try:
                            value=json.loads(line)
                            if type(value) is dict and set(value) in ({'listening','error'},{'listening','error','error_type','errno'},{'listening','port','gate_version','scope','runtime_profile'}):
                                item['startup_events'].append(value)
                        except (ValueError,UnicodeError):pass
            group=CGROUP/('gateway-'+str(index))
            item['resource_limits']={name:(group/name).read_text().strip() for name in ('memory.max','memory.peak','memory.events','pids.max','pids.peak','pids.events','cpu.max') if (group/name).exists()}
            result['gateways'].append(item)
        tag=None if REPORT_KEY is None else hmac.new(REPORT_KEY,REPORT_DOMAIN+canonical(result),hashlib.sha256).hexdigest()
        return {'record':result,'authentication':{'algorithm':'HKDF-SHA256/HMAC-SHA256','tag_hex':tag}}


def command(raw):
    document=parse(raw)
    if type(document) is not dict or set(document)!={'body','signature_base64'}:raise ReceiptError('invalid control envelope')
    body=document['body']
    if type(body) is not dict or set(body)!={'session','nonce','action','arguments'} or body['session']!=SESSION:raise ReceiptError('control session mismatch')
    key=serialization.load_der_public_key((ROOT/'owner-public.der').read_bytes())
    signature=base64.b64decode(document['signature_base64'],validate=True)
    key.verify(signature,CONTROL_DOMAIN+canonical(body),ec.ECDSA(hashes.SHA256()))
    with LOCK:
        expiry=NONCES.pop(body['nonce'],0)
        if expiry<time.monotonic():raise ReceiptError('control challenge expired or replayed')
        action=body['action'];arguments=body['arguments']
        if type(arguments) is not dict:raise ReceiptError('control arguments must be an object')
        if action=='start' and not arguments:start()
        elif action=='recipient-tests' and not arguments:recipient_tests()
        elif action=='expired-token-test' and not arguments:expired_token_test()
        elif action=='aead-tests' and not arguments:aead_tests()
        elif action=='resource-tests' and not arguments:resource_tests()
        elif action=='evaluate' and not arguments:evaluate()
        elif action=='benchmark' and set(arguments)=={'duration_seconds'}:evaluate(arguments['duration_seconds'])
        elif action=='pause-next-request' and set(arguments)=={'gateway'}:pause_next_request(arguments['gateway'])
        elif action=='enrollment-apply' and set(arguments)=={'certificate','policy_public_base64'}:
            REGISTRY.enroll(canonical(arguments['certificate']),release_public=(ROOT/'issuer-public.der').read_bytes(),policy_public=base64.b64decode(arguments['policy_public_base64'],validate=True))
            STATE['enrollment_update_applied']=True
        elif action=='close' and not arguments:
            for process in CHILDREN.values():
                if process.poll() is None:process.terminate()
            STATE['state']='CLOSED'
        else:raise ReceiptError('unsupported control operation')
        STATE['last_control_action']=action


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path=='/evidence':body=encode(EVIDENCE)
        elif self.path=='/challenge':
            with LOCK:
                now=time.monotonic();expired=[value for value,end in NONCES.items() if end<now]
                for value in expired:NONCES.pop(value,None)
                if len(NONCES)>=32:self.send_error(429);return
                nonce=secrets.token_hex(32);NONCES[nonce]=now+30
                body=canonical({'session':SESSION,'nonce':nonce,'enrollment_challenge':REGISTRY.challenge() if REGISTRY is not None else None})
        elif self.path.startswith('/status?'):
            challenge=self.path.removeprefix('/status?challenge=')
            if re.fullmatch('[0-9a-f]{64}',challenge) is None:self.send_error(400);return
            body=encode(observation(challenge))
        else:self.send_error(404);return
        self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
    def do_POST(self):
        if self.path!='/control':self.send_error(404);return
        try:
            length=int(self.headers.get('Content-Length','-1'))
            if not 0<length<=16384:raise ReceiptError('control request exceeds limit')
            self.connection.settimeout(5);command(self.rfile.read(length));body=canonical({'accepted':True})
            self.send_response(200);self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
        except Exception as error:
            print('MFENX_PRIVATE_CONTROL_DENIED',type(error).__name__,str(error)[:256],flush=True)
            self.send_error(403)
    def log_message(self,*args):pass


if __name__=='__main__':
    threading.Thread(target=bootstrap,daemon=True).start()
    ThreadingHTTPServer(('127.0.0.1',22601),Handler).serve_forever()
