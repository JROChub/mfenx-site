export const sfcsSampleGraph = {
  schema: "power-house/sfcs-fractal/v1-draft",
  nodes: {
    bias: {
      id: "bias",
      op: "const",
      inputs: [],
      params: { value: 17 },
      label: "Public bias",
    },
    decision: {
      id: "decision",
      op: "branch",
      inputs: ["gate", "score", "bias"],
      params: {},
      label: "Deterministic branch",
    },
    gate: {
      id: "gate",
      op: "const",
      inputs: [],
      params: { value: 1 },
      label: "Public condition",
    },
    score: {
      id: "score",
      op: "mul",
      inputs: ["sensor", "threshold"],
      params: {},
      label: "Structured product",
    },
    sensor: {
      id: "sensor",
      op: "input",
      inputs: [],
      params: {},
      label: "Public input",
    },
    threshold: {
      id: "threshold",
      op: "const",
      inputs: [],
      params: { value: 7 },
      label: "Public threshold",
    },
  },
  outputs: ["decision"],
};
