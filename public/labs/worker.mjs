import { runChecks, rebuildGraph } from "./engine.mjs";
import { VERIFIER_BUILD } from "./build.mjs";
self.onmessage = async ({ data }) => {
  const { id, revision, operation, request } = data;
  try {
    if (operation === "rebuild") {
      self.postMessage({
        id,
        revision,
        type: "rebuilt",
        graph: await rebuildGraph(request.graph),
      });
      return;
    }
    const result = await runChecks(request, (event) =>
      self.postMessage({ id, revision, ...event }),
    );
    self.postMessage({
      id,
      revision,
      type: "result",
      result: { ...result, verifier: VERIFIER_BUILD },
    });
  } catch (e) {
    self.postMessage({ id, revision, type: "error", message: e.message });
  }
};
