import { describe, expect, it } from "vitest";
import { espnGradesProp, hockeyBoxStat, type EspnStatGroup } from "./espn";

// ESPN NHL event 401891811 (2026-12-20, OTT @ CHI), Senators groups as served.
// "S" (shotsTotal) is shots on goal; "SOG" (shootoutGoals) is shootout goals.
const SKATER_KEYS = [
  "blockedShots", "hits", "takeaways", "plusMinus", "timeOnIce", "powerPlayTimeOnIce", "shortHandedTimeOnIce",
  "evenStrengthTimeOnIce", "shifts", "goals", "ytdGoals", "assists", "shotsTotal", "shotsMissed", "shootoutGoals",
  "faceoffsWon", "faceoffsLost", "faceoffPercent", "giveaways", "penalties", "penaltyMinutes",
];
const SKATER_LABELS = [
  "BS", "HT", "TK", "+/-", "TOI", "PPTOI", "SHTOI", "ESTOI", "SHFT", "G", "YTDG", "A", "S", "SM", "SOG", "FW", "FL", "FO%", "GV", "PN", "PIM",
];
const GOALIE_KEYS = [
  "goalsAgainst", "shotsAgainst", "shootoutSaves", "shootoutShotsAgainst", "saves", "savePct", "evenStrengthSaves",
  "powerPlaySaves", "shortHandedSaves", "timeOnIce", "ytdGoals", "penaltyMinutes",
];
const BATHERSON = ["1", "1", "0", "3", "16:57", "3:13", "0:00", "13:44", "26", "2", "15", "1", "4", "0", "0", "0", "0", "0.0", "1", "1", "2"];
const skaters = (name: string, athletes: { name: string; stats: string[] }[], keys = SKATER_KEYS): EspnStatGroup => ({
  name,
  labels: SKATER_LABELS,
  keys,
  athletes: athletes.map((a) => ({ athlete: { displayName: a.name }, stats: a.stats })),
});
const senators: EspnStatGroup[] = [
  skaters("forwards", [{ name: "Drake Batherson", stats: BATHERSON }]),
  skaters("defenses", [
    { name: "Thomas Chabot", stats: ["2", "0", "0", "-1", "23:26", "3:23", "0:51", "19:12", "24", "0", "2", "1", "1", "4", "0", "0", "0", "0.0", "1", "0", "0"] },
    { name: "Tyler Kleven", stats: ["1", "3", "0", "2", "14:28", "0:06", "0:44", "13:38", "21", "0", "3", "2", "0", "0", "0", "0", "0", "0.0", "0", "0", "0"] },
  ]),
  skaters("skaters", []),
  {
    name: "goalies",
    keys: GOALIE_KEYS,
    athletes: [{ athlete: { displayName: "Linus Ullmark" }, stats: ["2", "30", "0", "0", "28", ".933", "28", "0", "0", "59:53", "0", "0"] }],
  },
];

describe("hockeyBoxStat", () => {
  it("reads shots on goal from shotsTotal, never the 'SOG' column (shootout goals)", () => {
    expect(hockeyBoxStat(senators, "Drake Batherson", "Shots on Goal")).toEqual({ kind: "stat", value: 4 });
    expect(hockeyBoxStat(senators, "Thomas Chabot", "Shots on Goal")).toEqual({ kind: "stat", value: 1 });
  });

  it("keeps a real 0 for a skater who played and had no shots", () => {
    expect(hockeyBoxStat(senators, "Tyler Kleven", "Shots on Goal")).toEqual({ kind: "stat", value: 0 });
  });

  it("does not count a shootout goal as a shot", () => {
    const stats = [...BATHERSON];
    stats[SKATER_KEYS.indexOf("shotsTotal")] = "2";
    stats[SKATER_KEYS.indexOf("shootoutGoals")] = "1";
    expect(hockeyBoxStat([skaters("forwards", [{ name: "Drake Batherson", stats }])], "Drake Batherson", "Shots on Goal")).toEqual({ kind: "stat", value: 2 });
  });

  it("reads goals, assists, points and saves by key, not the season-to-date column", () => {
    expect(hockeyBoxStat(senators, "Drake Batherson", "Goals")).toEqual({ kind: "stat", value: 2 });
    expect(hockeyBoxStat(senators, "Drake Batherson", "Assists")).toEqual({ kind: "stat", value: 1 });
    expect(hockeyBoxStat(senators, "Drake Batherson", "Points")).toEqual({ kind: "stat", value: 3 });
    expect(hockeyBoxStat(senators, "Linus Ullmark", "Saves")).toEqual({ kind: "stat", value: 28 });
  });

  it("matches accented names the odds feed sends without accents", () => {
    const groups = [skaters("forwards", [{ name: "Tim Stützle", stats: BATHERSON }])];
    expect(hockeyBoxStat(groups, "Tim Stutzle", "Shots on Goal")).toEqual({ kind: "stat", value: 4 });
  });

  it("says absent for a scratch and dnp for 0:00 on ice, never a 0 that wins an Under", () => {
    expect(hockeyBoxStat(senators, "Healthy Scratch", "Shots on Goal")).toEqual({ kind: "absent" });
    const bench = SKATER_KEYS.map((k) => (k === "timeOnIce" ? "0:00" : "0"));
    expect(hockeyBoxStat([skaters("forwards", [{ name: "Bench Guy", stats: bench }])], "Bench Guy", "Shots on Goal")).toEqual({ kind: "dnp" });
  });

  it("says unreadable if ESPN renames the key, rather than falling back to a label", () => {
    const renamed = SKATER_KEYS.map((k) => (k === "shotsTotal" ? "sogTotal" : k));
    expect(hockeyBoxStat([skaters("forwards", [{ name: "Drake Batherson", stats: BATHERSON }], renamed)], "Drake Batherson", "Shots on Goal")).toMatchObject({ kind: "unreadable" });
  });

  it("says ambiguous when the name fits two players", () => {
    const groups = [skaters("forwards", [{ name: "Sebastian Aho", stats: BATHERSON }]), skaters("defenses", [{ name: "Sebastian Aho", stats: BATHERSON }])];
    expect(hockeyBoxStat(groups, "Sebastian Aho", "Shots on Goal")).toEqual({ kind: "ambiguous" });
  });

  it("only claims to grade the NHL props it can read", () => {
    expect(espnGradesProp("NHL", "Shots on Goal")).toBe(true);
    expect(espnGradesProp("NHL", "Receptions")).toBe(false);
  });
});
