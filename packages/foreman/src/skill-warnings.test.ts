import { describe, expect, it } from "vitest";
import { crowdedSkillAudiences } from "./skill-warnings.ts";

type Aimed = Parameters<typeof crowdedSkillAudiences>[0][number];

function skills(count: number, factory: Aimed["audience"]["factory"], more: Partial<Aimed> = {}): Aimed[] {
  return Array.from({ length: count }, () => ({ enabled: true, runsCode: false, audience: { factory, assistant: false }, ...more }));
}

describe("which audiences have more than 20 Skills on", () => {
  it("names an audience with 21 enabled Skills, counting everyone's, and not one with 20", () => {
    expect(crowdedSkillAudiences([...skills(18, ["backend"]), ...skills(3, ["everyone"]), ...skills(17, ["frontend"])])).toEqual([
      { audience: "backend", label: "backend", count: 21 },
    ]);
  });

  it("counts only enabled Skills", () => {
    expect(crowdedSkillAudiences([...skills(20, ["pm"]), ...skills(5, ["pm"], { enabled: false })])).toEqual([]);
  });

  it("names everyone alone when everyone's Skills are over the limit by themselves", () => {
    expect(crowdedSkillAudiences(skills(21, ["everyone"]))).toEqual([{ audience: "everyone", label: "everyone", count: 21 }]);
  });

  it("names the Assistant, counting only the Skills it can get", () => {
    const forAssistant = (count: number, runsCode = false) =>
      skills(count, [], { runsCode, audience: { factory: [], assistant: true } });
    expect(crowdedSkillAudiences([...forAssistant(20), ...forAssistant(3, true)])).toEqual([]);
    expect(crowdedSkillAudiences(forAssistant(22))).toEqual([{ audience: "assistant", label: "the Assistant", count: 22 }]);
  });
});
