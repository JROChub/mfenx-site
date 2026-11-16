package policy
import rego.v1
default allow := false
allow if {
    data.plugin == "resource"
    data["resource-path"] == ["mfenx","model-keys","94055471c5bc05b6db5a8b6717af227d4c2b913e0abd729532c003a8064179c4-8f004f576a9ac96daa664353"]
    count(data.query) == 0
    remaining := 1794825428000000000 - time.now_ns()
    remaining > 0
    remaining <= 300000000000
    count(input.submods) == 2
    cpu := input.submods.cpu0
    gpu := input.submods.gpu0
    cpu["ear.status"] == "affirming"
    cpu["ear.trustworthiness-vector"].hardware == 2
    cpu["ear.trustworthiness-vector"].executables == 3
    cpu["ear.trustworthiness-vector"].configuration == 2
    gpu["ear.status"] == "affirming"
    gpu["ear.trustworthiness-vector"].hardware == 2
    gpu["ear.trustworthiness-vector"].executables == 3
    gpu["ear.trustworthiness-vector"].configuration == 3
    gpu_evidence := gpu["ear.veraison.annotated-evidence"].nvidia
    gpu_evidence.hwmodel == "GH100"
    gpu_evidence.ueid == "492911989370175818968236527014801387942610120887"
    gpu_evidence["x-nvidia-gpu-driver-version"] == "595.91.07"
    gpu_evidence["x-nvidia-gpu-vbios-version"] == "96.00.9F.00.04"
    gpu_evidence.dbgstat == "disabled"
    gpu_evidence.secboot == true
    gpu_evidence["x-nvidia-overall-att-result"] == true
    evidence := cpu["ear.veraison.annotated-evidence"]["az-snp-vtpm"]
    evidence.measurement == "ZYfUHkaZXXGAj32S2Fng7Qk76jxVo0LIZqIM0aITrk4gJBvbxE1SVSItplzOHH9I"
    evidence.policy_debug_allowed == "false"
    evidence.policy_migrate_ma == "false"
    to_number(evidence.reported_tcb_bootloader) >= 10
    to_number(evidence.reported_tcb_microcode) >= 88
    to_number(evidence.reported_tcb_snp) >= 27
    to_number(evidence.reported_tcb_tee) >= 0
    evidence.tpm.pcr00 == "372bf3434345039622a009784b504a488efd26a4d2d551d12e39d3ac7de232db"
    evidence.tpm.pcr02 == "31bab2da1c9a8a6059eac59a4b7e5dec065190a834fce18beb34bf5ccd3e3443"
    evidence.tpm.pcr04 == "742e56b4c62ee566e538e082400c17ca56a0ffc111755d0f09f8ae92ab8115b8"
    evidence.tpm.pcr07 == "c03136b44841528066269a3bafa24d1edc07fb5a8a83e4657756b1308bec31a9"
    evidence.tpm.pcr08 == "0169eb08bc81dd040087af0f39805c14974af9452d79e192981f87f0a1efde40"
    evidence.tpm.pcr09 == "15738fba90cbb93f77b7de0b60125b8fa656273903acde8eec4876698260e0c8"
    evidence.tpm.pcr14 == "306f9d8b94f17d93dc6e7cf8f5c79d652eb4c6c4d13de2dddc24af416e13ecaf"
}
