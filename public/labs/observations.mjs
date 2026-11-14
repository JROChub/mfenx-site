export function classifyPortalInput(raw) {
  const trimmed = raw.trim();
  const rootIdPattern =
    /^(rootid|seed)[:/_-]\S+|^(rootid[:/_-])?[a-f0-9]{32,}|^(phx|pha|phm|root|branch|replay|sha256):[a-f0-9]{16,}/i;
  if (rootIdPattern.test(trimmed)) {
    return {
      kind: "rootid-seed",
      label: "ROOTID SEED",
      normalized: trimmed.toLowerCase(),
      detail:
        "The browser interpreted this as an identity or digest seed and produced a deterministic local RootID observation.",
    };
  }

  const webUrlLike = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed);
  const bareDomainLike = /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(
    trimmed,
  );
  try {
    if (!webUrlLike && !bareDomainLike) throw new Error("not a web URL");
    const parsed = new URL(webUrlLike ? trimmed : `https://${trimmed}`);
    return {
      kind: "url",
      label: "URL",
      normalized: parsed.href,
      detail:
        "The browser fingerprinted the normalized URL string locally. It did not crawl the URL or claim remote content truth.",
    };
  } catch {
    const looksLikeClaim =
      trimmed.length <= 180 &&
      /^(claim:|prove:|verify:|rootid:|[a-z0-9][^{}[\]\n]{8,})/i.test(trimmed);
    return {
      kind: looksLikeClaim ? "claim" : "content",
      label: looksLikeClaim ? "CLAIM" : "TEXT",
      normalized: trimmed,
      detail:
        "The browser fingerprinted the pasted content locally and created a deterministic RootID observation without uploading it.",
    };
  }
}
