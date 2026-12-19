import { describe, expect, it } from "vitest";
import { crowdedSkillAudiences } from "./skill-warnings.ts";

type Aimed = Parameters<typeof crowdedSkillAudiences>[0][number];

function skills(count: number, audience: Aimed["audience"], more: Partial<Aimed> = {}): Aimed[] {
  return Array.from({ length: count }, () => ({ enabled: true, audience, ...more }));
}

describe("which factory audiences have more than 20 Factory skills on", () => {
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
});
