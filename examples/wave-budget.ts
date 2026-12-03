import { analyzeTopology } from "../topology.ts";

const args = process.argv.slice(2);
const caps = args.length ? args.map(Number) : [20_000, 27_000, 32_000];
const tasks = [
  { id: "audit-auth", dependsOn: [], estimatedTokens: 9_000 },
  { id: "audit-billing", dependsOn: [], estimatedTokens: 9_500 },
  { id: "audit-webhooks", dependsOn: [], estimatedTokens: 8_500 },
];

console.log("cap\testimated wave\trecommended topology");
for (const cap of caps) {
  const result = analyzeTopology(tasks, { maxWaveTokens: cap });
  console.log(`${cap}\t${result.maxWaveEstimatedTokens}\t${result.topology}`);
}
