#!/usr/bin/env python3
"""Exercise an installed customer runtime with an independently issued license.

No license is minted here. Customer identities, receipt statements and the local
OIDC issuer are disposable fixtures. Real ES256 tokens, HTTPS JWKS retrieval and
loopback HTTP requests exercise the installed authentication and API paths.
This is not production identity-provider, model admission or inference evidence.
Run using the installed runtime's Python, with independently enrolled issuer
trust and holder identity. Output contains case names, outcomes and digests only.
"""
import argparse
import base64
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.metadata import version
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import threading
import time


def run(args):
    import httpx
    import jwt
    import uvicorn
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from gate_control.config import PLANS, Settings
    from gate_control.licensed_app import create_app
    from gate_control.license_runtime import LicenseRuntime, RuntimeSettings
    from gate_control.license_verify import LicenseError
    from mfenx_gate import ReceiptError, verify_receipt
    from mfenx_gate.receipt import _sign, generate_keypair, sha256

    assert version('mfenx-gate-control-plane') == args.expected_version
    work = args.work_directory.absolute()
    work.mkdir(mode=0o700, exist_ok=False)
    now = [int(time.time())]
    results = []

    def record(name, condition, **details):
        result = {'case': name, 'status': 'pass' if condition else 'fail', **details}
        results.append(result)
        print(json.dumps(result, sort_keys=True), flush=True)
        if not condition:
            raise AssertionError(name)

    license_bytes = args.license.read_bytes()
    license_file = work / 'deployment-license.json'
    license_file.write_bytes(license_bytes)
    cfg = RuntimeSettings(license_file=str(license_file), issuer_key_file=str(args.issuer_key.absolute()),
                          key_id=args.key_id, issuer=args.issuer, holder_sha256=args.holder_sha256,
                          environment='live', default_org_plan='private')
    runtime = LicenseRuntime(cfg, clock=lambda: now[0])
    entitlement = runtime.verify()
    record('supplied_license_signature_and_scope', entitlement['environment'] == 'live',
           plan=entitlement['plan'], issuer=entitlement['issuer'], key_id=entitlement['key_id'],
           license_sha256=hashlib.sha256(license_bytes).hexdigest())

    # A new local HTTPS identity fixture. It cannot issue MFENX entitlements.
    tls_key, cert = work/'identity-tls.key', work/'identity-tls.pem'
    subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1',
                    '-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost',
                    '-keyout',str(tls_key),'-out',str(cert)], check=True, capture_output=True)
    identity_key = ec.generate_private_key(ec.SECP256R1())
    jwk = json.loads(jwt.algorithms.ECAlgorithm.to_jwk(identity_key.public_key()))
    jwk.update(kid='qualification-identity', use='sig', alg='ES256')
    jwks_reads = [0]

    class JWKS(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != '/jwks':
                self.send_error(404)
                return
            jwks_reads[0] += 1
            raw = json.dumps({'keys':[jwk]}).encode()
            self.send_response(200)
            self.send_header('Content-Type','application/json')
            self.send_header('Content-Length',str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def log_message(self, *_):
            pass

    identity = ThreadingHTTPServer(('127.0.0.1',0), JWKS)
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert,tls_key)
    identity.socket = tls.wrap_socket(identity.socket,server_side=True)
    identity_thread = threading.Thread(target=identity.serve_forever,daemon=True)
    identity_thread.start()
    previous_cert = os.environ.get('SSL_CERT_FILE')
    os.environ['SSL_CERT_FILE'] = str(cert)
    issuer = 'https://identity.customer-qualification.invalid'
    settings = Settings(database=str(work/'organizations.sqlite3'), public_origin='https://gate.customer-qualification.invalid',
                        oidc_issuer=issuer, oidc_audience='customer-runtime-qualification',
                        oidc_jwks_url=f'https://localhost:{identity.server_port}/jwks')
    app = create_app(settings,license_settings=cfg,clock=lambda:now[0])
    listener = socket.socket()
    listener.bind(('127.0.0.1',0))
    listener.listen(32)
    port = listener.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(app,host='127.0.0.1',port=port,ws='none',lifespan='off',
                                          access_log=False,log_level='critical'))
    thread = threading.Thread(target=server.run,kwargs={'sockets':[listener]},daemon=True)
    thread.start()
    client = httpx.Client(base_url=f'http://127.0.0.1:{port}',timeout=10,trust_env=False)

    def token(subject, **changes):
        claims = {'iss':issuer,'aud':settings.oidc_audience,'sub':subject,'iat':int(time.time())-1,
                  'exp':int(time.time())+600,'scope':'gate:access',**changes}
        return jwt.encode(claims,identity_key,algorithm='ES256',headers={'kid':jwk['kid']})

    def request(method,path,*,bearer=None,body=None,headers=None):
        h = dict(headers or {})
        if bearer:
            h['Authorization'] = 'Bearer '+bearer
        return client.request(method,path,json=body,headers=h)

    try:
        for _ in range(100):
            if server.started:
                break
            time.sleep(.02)
        record('loopback_service_started',server.started)
        health = request('GET','/health').json()
        record('paid_runtime_available',health['paid_features_available'] and not health['hosted_billing_enabled'])
        owner, outsider = token('owner'),token('outsider')
        r = request('POST','/v1/account',bearer=owner,body={'organization_name':'Purchased runtime qualification'})
        record('account_creation_with_real_oidc_signature',r.status_code == 200 and jwks_reads[0] > 0)
        account = r.json()
        org = account['organizations'][0]['id']
        root = '/v1/orgs/'+org
        r = request('GET',root+'/usage',bearer=owner)
        record('purchased_plan_and_allowance',r.status_code == 200 and r.json()['plan'] == entitlement['plan']
               and r.json()['allowance'] == PLANS[entitlement['plan']]['monthly_receipts'])
        record('missing_identity_denied',request('GET',root+'/receipts').status_code == 401)
        record('wrong_audience_denied',request('GET',root+'/receipts',bearer=token('owner',aud='wrong')).status_code == 401)
        record('missing_oidc_scope_denied',request('GET',root+'/receipts',bearer=token('owner',scope='unrelated')).status_code == 401)
        r = request('POST','/v1/account',bearer=outsider,body={'organization_name':'Isolated other tenant'})
        record('other_account_created',r.status_code == 200)
        other_user = r.json()['user_id']
        record('cross_tenant_denied',request('GET',root+'/receipts',bearer=outsider).status_code == 403)
        r = request('POST',root+'/tokens',bearer=owner,body={'scopes':['receipts:read']})
        record('scoped_token_creation',r.status_code == 200)
        scoped = r.json()
        record('scoped_history_read',request('GET',root+'/receipts',bearer=scoped['token']).status_code == 200)
        record('scoped_token_cannot_administer',request('POST',root+'/tokens',bearer=scoped['token'],
                                                       body={'scopes':['receipts:read']}).status_code == 403)
        private,public = generate_keypair()
        if args.receipt_directory:
            public = (args.receipt_directory/'issuer-public.der').read_bytes()
            executed_receipt = (args.receipt_directory/'release-receipt.json').read_bytes()
            statement = json.loads(executed_receipt)['statement']
            approved_contract = statement['contract_sha256']
        else:
            executed_receipt = None
            approved_contract = '1'*64
        r = request('POST',root+'/issuer-keys',bearer=owner,body={'public_key_spki_base64':base64.b64encode(public).decode()})
        record('receipt_trust_enrollment',r.status_code == 200)
        approved_contract = 'sha256:'+approved_contract.removeprefix('sha256:')
        policy = {'evaluation_contract_sha256':approved_contract,'allowed_issuer_key_ids':[sha256(public)],'allowed_formats':['onnx']}
        r = request('POST',root+'/policies',bearer=owner,body=policy)
        record('policy_publication',r.status_code == 200)
        instant = datetime.fromtimestamp(now[0],timezone.utc)
        stamp = lambda t:t.strftime('%Y-%m-%dT%H:%M:%SZ')
        fixture_statement = {'id':'local-purchased-runtime-fixture','issued_at':stamp(instant-timedelta(seconds=1)),
                     'expires_at':stamp(instant+timedelta(hours=1)),'profile':'onnx-finite-evaluation/v1',
                     'artifact':{'format':'onnx','sha256':'sha256:'+'2'*64,'bytes':123},
                     'parent_sha256':'sha256:'+'3'*64,'contract_sha256':'sha256:'+'1'*64,
                     'evaluation':{'decision':'PASS','report_sha256':'sha256:'+'4'*64,'samples':1000,
                                   'source_correct':990,'candidate_correct':990,'decision_changes':0,
                                   'candidate_p95_latency_ns':10000}}
        raw = executed_receipt or _sign(fixture_statement,private,'Local receipt fixture issuer')
        statement = json.loads(raw)['statement']
        body = {'receipt_json':raw.decode(),'retain_metadata':True}
        retry_key = 'purchased-qualification'
        if args.registration_client:
            from gate_control.app import PolicyInput
            canonical = lambda value:json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=True).encode()
            expected_policy = 'sha256:'+hashlib.sha256(canonical(PolicyInput(**policy).model_dump())).hexdigest()
            receipt_digest = sha256(canonical(json.loads(raw)))
            retry_key = 'mfenx-'+hashlib.sha256(canonical({'organization':org,'receipt_sha256':receipt_digest})).hexdigest()
            receipt_file = work/'evaluated-receipt.json'
            receipt_file.write_bytes(raw)
            r = request('POST',root+'/tokens',bearer=owner,body={'scopes':['policies:read','receipts:write']})
            record('customer_cli_token_creation',r.status_code==200)
            cli_token = r.json()
            command = [sys.executable,'-I',str(args.registration_client),'--runtime-url',str(client.base_url).rstrip('/'),
                       '--organization',org,'--receipt',str(receipt_file),'--expected-policy-sha256',expected_policy,
                       '--retain-metadata','--allow-loopback-http']
            child_env = {**os.environ,'MFENX_GATE_TOKEN':cli_token['token']}
            for attempt in range(2):
                result = subprocess.run(command,capture_output=True,text=True,env=child_env,timeout=30)
                accepted = json.loads(result.stdout) if result.returncode==0 else {}
                record('downloaded_registration_client_'+('first_use' if attempt==0 else 'safe_retry'),
                       result.returncode==0 and accepted.get('registered') is True
                       and accepted.get('replayed') is (attempt==1)
                       and accepted.get('deployment_authorized') is False)
        r = request('POST',root+'/receipts',bearer=owner,body=body,headers={'Idempotency-Key':retry_key})
        record('governed_receipt_registration',r.status_code == 200 and r.json()['registered']
               and r.json()['deployment_authorized'] is False and r.json()['artifact_status']=='NOT_CHECKED'
               and r.json()['replay_status']=='NOT_PERFORMED')
        r = request('POST',root+'/receipts',bearer=owner,body=body,headers={'Idempotency-Key':retry_key})
        record('idempotent_receipt_retry',r.status_code == 200 and r.json()['replayed'])
        record('retry_not_double_counted',request('GET',root+'/usage',bearer=owner).json()['managed_registrations']==1)
        with ThreadPoolExecutor(max_workers=8) as pool:
            simultaneous = list(pool.map(lambda _:request('POST',root+'/receipts',bearer=owner,body=body,
                                                         headers={'Idempotency-Key':retry_key}),range(16)))
        record('concurrent_retries_preserve_single_registration',
               all(r.status_code==200 and r.json()['replayed'] for r in simultaneous)
               and request('GET',root+'/usage',bearer=owner).json()['managed_registrations']==1)
        altered_policy = {**policy,'evaluation_contract_sha256':'5'*64}
        r = request('POST',root+'/policies',bearer=owner,body=altered_policy)
        record('changed_policy_applied',r.status_code==200)
        r = request('POST',root+'/receipts',bearer=owner,body=body,
                    headers={'Idempotency-Key':'wrong-contract'})
        record('wrong_contract_denied',r.status_code==422)
        r = request('POST',root+'/policies',bearer=owner,body=policy)
        record('approved_policy_restored',r.status_code==200)
        damaged = json.loads(raw);damaged['statement']['id']='modified'
        r = request('POST',root+'/receipts',bearer=owner,body={'receipt_json':json.dumps(damaged)},
                    headers={'Idempotency-Key':'damaged-signature'})
        record('altered_receipt_denied',r.status_code==422)
        r = request('POST',root+'/members',bearer=owner,body={'user_id':other_user,'role':'member'})
        record('membership_addition',r.status_code==200 and request('GET',root+'/receipts',bearer=outsider).status_code==200)
        r = request('DELETE',root+'/members/'+other_user,bearer=owner)
        record('membership_removal_enforced',r.status_code==200 and request('GET',root+'/receipts',bearer=outsider).status_code==403)
        r = request('DELETE',root+'/tokens/'+scoped['id'],bearer=owner)
        record('token_revocation_enforced',r.status_code==200 and request('GET',root+'/receipts',bearer=scoped['token']).status_code==401)
        license_file.write_bytes(license_bytes.replace(b'"team"',b'"private"') if entitlement['plan']=='team'
                                 else license_bytes[:-2]+b'xx')
        record('tampered_license_blocks_service',request('GET',root+'/usage',bearer=owner).status_code==503)
        license_file.write_bytes(license_bytes)
        record('license_restoration_recovers_service',request('GET',root+'/usage',bearer=owner).status_code==200)
        license_file.unlink()
        record('missing_license_blocks_service',request('GET',root+'/usage',bearer=owner).status_code==503)
        license_file.write_bytes(license_bytes)
        now[0] = entitlement['expires_at']
        record('signed_expiry_with_test_clock_blocks_service',request('GET',root+'/usage',bearer=owner).status_code==503
               and not request('GET','/health').json()['paid_features_available'])
        # The verifier's clock is advanced; the host clock and signed license are unchanged.
        record('free_receipt_verification_survives_license_expiry',
               verify_receipt(raw,public)['receipt']['statement']['id']==statement['id'])
        now[0] = int(time.time())
        record('no_hosted_billing_routes',request('POST',root+'/billing/checkout',bearer=owner,body={'plan':'team'}).status_code==404)
        wrong = LicenseRuntime(replace(cfg,holder_sha256='sha256:'+'0'*64),clock=lambda:now[0])
        record('wrong_holder_denied',not wrong.available())
        record('restored_runtime_healthy',request('GET',root+'/usage',bearer=owner).status_code==200)
        if args.renewed_license:
            renewed_bytes = args.renewed_license.read_bytes()
            renewed_cfg = replace(cfg,license_file=str(args.renewed_license.absolute()))
            renewed = LicenseRuntime(renewed_cfg,clock=lambda:now[0]).verify()
            record('renewed_license_matches_original_purchase',
                   renewed['license_id']==entitlement['license_id'] and renewed['plan']==entitlement['plan'])
            replacement = work/'renewed-license.tmp'
            replacement.write_bytes(renewed_bytes)
            os.replace(replacement,license_file)
            record('real_license_renewal_without_service_restart',request('GET',root+'/usage',bearer=owner).status_code==200)
        # Restart the actual service against the retained database and license.
        client.close()
        server.should_exit = True
        thread.join(timeout=10)
        record('runtime_shutdown_completed',not thread.is_alive())
        listener = socket.socket()
        listener.bind(('127.0.0.1',0))
        listener.listen(32)
        port = listener.getsockname()[1]
        restarted = create_app(settings,license_settings=cfg,clock=lambda:now[0])
        server = uvicorn.Server(uvicorn.Config(restarted,host='127.0.0.1',port=port,ws='none',lifespan='off',
                                              access_log=False,log_level='critical'))
        thread = threading.Thread(target=server.run,kwargs={'sockets':[listener]},daemon=True)
        thread.start()
        client = httpx.Client(base_url=f'http://127.0.0.1:{port}',timeout=10,trust_env=False)
        for _ in range(100):
            if server.started:
                break
            time.sleep(.02)
        record('runtime_restart_preserves_usage',server.started
               and request('GET',root+'/usage',bearer=owner).json()['managed_registrations']==1)
        history = request('GET',root+'/receipts',bearer=owner)
        record('runtime_restart_preserves_history',history.status_code==200 and len(history.json()['receipts'])==1)
        record('runtime_restart_preserves_token_revocation',request('GET',root+'/receipts',bearer=scoped['token']).status_code==401)
        record('runtime_restart_preserves_membership_removal',request('GET',root+'/receipts',bearer=outsider).status_code==403)
        print(json.dumps({'case':'purchased_runtime_summary','status':'pass','cases':len(results),
                          'runtime_version':version('mfenx-gate-control-plane'),
                          'sdk_version':version('mfenx-gate'),'license_supplied_by_operator':True,
                          'production_oidc_tested':False,'model_inference_tested':False}),flush=True)
    finally:
        client.close()
        server.should_exit = True
        thread.join(timeout=10)
        identity.shutdown()
        identity.server_close()
        if previous_cert is None:
            os.environ.pop('SSL_CERT_FILE',None)
        else:
            os.environ['SSL_CERT_FILE']=previous_cert


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--license',type=Path,required=True)
    parser.add_argument('--issuer-key',type=Path,required=True)
    parser.add_argument('--key-id',required=True)
    parser.add_argument('--issuer',required=True)
    parser.add_argument('--holder-sha256',required=True)
    parser.add_argument('--expected-version',required=True)
    parser.add_argument('--work-directory',type=Path,required=True)
    parser.add_argument('--receipt-directory',type=Path,
                        help='Locally evaluated receipt and its independently retained issuer-public.der')
    parser.add_argument('--registration-client',type=Path,help='Independently authenticated customer registration CLI')
    parser.add_argument('--renewed-license',type=Path,help='A separately renewed signed license for this same purchase')
    os.umask(0o077)
    try:
        run(parser.parse_args())
    except Exception as error:
        print(json.dumps({'case':'purchased_runtime_summary','status':'fail','error_type':type(error).__name__}),flush=True)
        raise
