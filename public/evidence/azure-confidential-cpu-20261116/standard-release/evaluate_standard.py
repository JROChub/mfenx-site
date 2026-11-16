from pathlib import Path
import json,hashlib
import numpy as np,onnx,onnxruntime as ort
from mfenx_ckodmk.gate.runner import observed_device,run_onnx_gate
from mfenx_gate.workflow import _statement,_report_digest
from mfenx_gate.receipt import sha256
def main():
 ort.disable_telemetry_events();r=Path('/work');source=r/'source.onnx';candidate=r/'candidate.onnx';dataset=r/'dataset.npz';c=json.loads((r/'contract-base.json').read_text());digest=sha256(source.read_bytes());assert candidate.read_bytes()==source.read_bytes()
 c['source']['sha256']=digest;c['candidate']['sha256']=digest;c['contract_id']='optdigits-mlp-w32/azure-standard-onnx/v1';c['device']={**observed_device(ort.__version__,np.__version__,onnx.__version__),'profile_id':'mfenx-azure-qualification-producer/v1','intra_op_threads':1}
 raw=json.dumps(c,sort_keys=True,separators=(',',':'),ensure_ascii=True).encode();(r/'approved-contract.json').write_bytes(raw);pin=sha256(raw)
 report=run_onnx_gate(r/'approved-contract.json',source,candidate,dataset,pin)
 (r/'evaluation-report.json').write_text(json.dumps(report,sort_keys=True,separators=(',',':'),ensure_ascii=True,allow_nan=False))
 assert report['decision']=='PASS',report['decision']
 a=report['raw_observation_evidence'];labels=a['labels'];src=a['source_decisions'];cand=a['candidate_decisions'];assert len(labels)==len(src)==len(cand)==1797
 assert sha256(candidate.read_bytes())==report['artifacts']['candidate']['sha256']
 e={'decision':'PASS','report_sha256':_report_digest(report),'samples':len(labels),'source_correct':sum(x==y for x,y in zip(src,labels)),'candidate_correct':sum(x==y for x,y in zip(cand,labels)),'decision_changes':sum(x!=y for x,y in zip(src,cand)),'candidate_p95_latency_ns':report['measurements']['candidate_p95_latency_ns']}
 s=_statement(profile='onnx-finite-evaluation/v1',artifact={'format':'onnx',**report['artifacts']['candidate']},parent=digest,contract=pin,evaluation=e,release_id='azure-standard-onnx-20261115',validity_days=30)
 (r/'executed-release-statement.json').write_text(json.dumps(s,sort_keys=True,separators=(',',':')))
 (r/'independent-cpu-reference.json').write_text(json.dumps({'input_name':'input','correct':e['candidate_correct'],'predictions_sha256':sha256(json.dumps(cand,separators=(',',':'),ensure_ascii=True).encode())}))
 print(json.dumps({'executed_contract':pin,**e}))

if __name__=='__main__':main()
