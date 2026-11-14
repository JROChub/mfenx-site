// Context has no access to the parent workspace's imported artifact state.
if (new URL(location.href).searchParams.get("reference") === "1")
  document.body.classList.remove("context-only");
