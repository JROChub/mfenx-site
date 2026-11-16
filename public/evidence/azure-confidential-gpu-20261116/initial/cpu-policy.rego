package policy
import rego.v1
default hardware := 97
default executables := 33
default configuration := 36
hardware_matches if {
    evidence := input["az-snp-vtpm"]
    evidence.measurement == "ZYfUHkaZXXGAj32S2Fng7Qk76jxVo0LIZqIM0aITrk4gJBvbxE1SVSItplzOHH9I"
    evidence.policy_debug_allowed == "false"
    evidence.policy_migrate_ma == "false"
    to_number(evidence.reported_tcb_bootloader) >= 10
    to_number(evidence.reported_tcb_microcode) >= 88
    to_number(evidence.reported_tcb_snp) >= 27
    to_number(evidence.reported_tcb_tee) >= 0
}
boot_matches if {
    hardware_matches
    evidence := input["az-snp-vtpm"]
    evidence.tpm.pcr00 == "372bf3434345039622a009784b504a488efd26a4d2d551d12e39d3ac7de232db"
    evidence.tpm.pcr02 == "31bab2da1c9a8a6059eac59a4b7e5dec065190a834fce18beb34bf5ccd3e3443"
    evidence.tpm.pcr04 == "742e56b4c62ee566e538e082400c17ca56a0ffc111755d0f09f8ae92ab8115b8"
    evidence.tpm.pcr07 == "c03136b44841528066269a3bafa24d1edc07fb5a8a83e4657756b1308bec31a9"
    evidence.tpm.pcr08 == "0169eb08bc81dd040087af0f39805c14974af9452d79e192981f87f0a1efde40"
    evidence.tpm.pcr09 == "15738fba90cbb93f77b7de0b60125b8fa656273903acde8eec4876698260e0c8"
    evidence.tpm.pcr14 == "306f9d8b94f17d93dc6e7cf8f5c79d652eb4c6c4d13de2dddc24af416e13ecaf"
}
hardware := 2 if { hardware_matches }
executables := 3 if { boot_matches }
configuration := 2 if {
    boot_matches
    evidence := input["az-snp-vtpm"]
    evidence.policy_abi_major == "0"
    evidence.policy_abi_minor == "31"
    evidence.platform_smt_enabled == "false"
    evidence.platform_tsme_enabled == "false"
    evidence.policy_single_socket == "false"
    evidence.policy_smt_allowed == "true"
}
trust_claims := {"hardware":hardware,"executables":executables,"configuration":configuration,
    "file-system":0,"instance-identity":0,"runtime-opaque":0,"storage-opaque":0,"sourced-data":0}
