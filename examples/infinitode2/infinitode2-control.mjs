import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, createHash } from "node:crypto";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_JOURNAL = path.join(HERE, "control-journal.jsonl");
const DEFAULT_CAPTURE_DIR = path.join(HERE, "captures");
const DEFAULT_DAMAGE_MATRIX =
  "C:\\Program Files (x86)\\Steam\\steamapps\\common\\Infinitode 2\\res\\tower-enemy-damage-matrix.json";

const ALLOWED_INTENTS = new Set([
  "pause",
  "resume",
  "disable_auto",
  "slow_down",
  "select_build_platform",
  "preview_tower",
  "confirm_tower_build",
  "upgrade_tower",
  "sell_tower",
  "set_tower_target",
  "choose_tower_skill",
  "activate_round_ability",
  "ability_target",
  "advance_wave",
  "open_restart",
  "restart",
]);

const CONTROL_INTENTS = new Set(["pause", "disable_auto", "slow_down"]);

function isoNow() {
  return new Date().toISOString();
}

function asNumber(value) {
  return Number.isFinite(value) ? value : null;
}

function asBoolean(value) {
  return typeof value === "boolean" ? value : null;
}

function normalizePowerProfile(value) {
  if (!value || typeof value !== "object") return null;
  return {
    complete: asBoolean(value.complete),
    source: value.source == null ? null : String(value.source),
    stats: Array.isArray(value.stats)
      ? value.stats.map((stat) => ({
          name: String(stat.name ?? "").trim().toLowerCase(),
          value: asNumber(stat.value),
          unit: String(stat.unit ?? "").trim(),
          layer: ["base", "effective"].includes(stat.layer) ? stat.layer : "unknown",
          includesModifiers: asBoolean(stat.includesModifiers),
          source: stat.source == null ? null : String(stat.source),
        }))
      : [],
    modifiers: Array.isArray(value.modifiers)
      ? value.modifiers.map((modifier) => ({
          name: String(modifier.name ?? ""),
          sourceType: String(modifier.sourceType ?? "unknown"),
          stat: String(modifier.stat ?? "unknown").trim().toLowerCase(),
          multiplier: asNumber(modifier.multiplier),
          additive: asNumber(modifier.additive),
          applies: asBoolean(modifier.applies),
          confirmed: asBoolean(modifier.confirmed),
          evidence: modifier.evidence == null ? null : String(modifier.evidence),
        }))
      : null,
    accountBonusMultiplier: asNumber(value.accountBonusMultiplier),
    accountBonusReviewed: asBoolean(value.accountBonusReviewed),
    accountBonusEvidence: value.accountBonusEvidence == null ? null : String(value.accountBonusEvidence),
  };
}

function normalizeEffectiveness(value) {
  if (!value || typeof value !== "object") return null;
  return {
    source: value.source == null ? null : String(value.source),
    scope: ["cumulative", "interval"].includes(value.scope) ? value.scope : "unknown",
    comparisonKey: value.comparisonKey == null ? null : String(value.comparisonKey),
    fromWave: asNumber(value.fromWave),
    throughWave: asNumber(value.throughWave),
    intervalSeconds: asNumber(value.intervalSeconds),
    damageDealt: asNumber(value.damageDealt),
    kills: asNumber(value.kills),
    assistedKills: asNumber(value.assistedKills),
    supportEvents: asNumber(value.supportEvents),
    resourcesGenerated: asNumber(value.resourcesGenerated),
    coinsGenerated: asNumber(value.coinsGenerated),
    shots: asNumber(value.shots),
    hits: asNumber(value.hits),
    misses: asNumber(value.misses),
    activeSeconds: asNumber(value.activeSeconds),
    assessment: value.assessment && typeof value.assessment === "object"
      ? {
          rating: String(value.assessment.rating ?? "unknown"),
          notes: String(value.assessment.notes ?? ""),
          evidence: value.assessment.evidence == null ? null : String(value.assessment.evidence),
        }
      : null,
    byEnemyType: Array.isArray(value.byEnemyType)
      ? value.byEnemyType.map((item) => ({
          type: normalizedName(item.type),
          damageDealt: asNumber(item.damageDealt),
          kills: asNumber(item.kills),
          assistedKills: asNumber(item.assistedKills),
          supportEvents: asNumber(item.supportEvents),
          resourcesGenerated: asNumber(item.resourcesGenerated),
          coinsGenerated: asNumber(item.coinsGenerated),
          shots: asNumber(item.shots),
          hits: asNumber(item.hits),
          misses: asNumber(item.misses),
          activeSeconds: asNumber(item.activeSeconds),
          effectsApplied: Array.isArray(item.effectsApplied)
            ? item.effectsApplied.map((effect) => ({
                name: String(effect.name ?? ""),
                count: asNumber(effect.count),
                magnitude: asNumber(effect.magnitude),
                unit: effect.unit == null ? null : String(effect.unit),
                durationSeconds: asNumber(effect.durationSeconds),
              }))
            : null,
        }))
      : null,
  };
}

function sampleCompleteness(tower) {
  const power = tower.powerProfile;
  const effectiveness = tower.effectiveness;
  const modifiersComplete = Array.isArray(power?.modifiers) && power.modifiers.every((modifier) =>
    modifier.confirmed === true && modifier.applies != null &&
    (modifier.applies === false || (modifier.stat !== "unknown" && (modifier.multiplier != null || modifier.additive != null))),
  );
  const hasBasePowerMetric = power?.stats?.some((stat) => stat.layer === "base") === true;
  const hasEffectivePowerMetric = power?.stats?.some((stat) => stat.layer === "effective" && stat.includesModifiers === true) === true;
  const powerComplete = Boolean(
    power?.complete === true && modifiersComplete && hasBasePowerMetric && hasEffectivePowerMetric && power.accountBonusReviewed === true &&
    power.accountBonusMultiplier != null && power.accountBonusEvidence && power.source && power.stats.length > 0 &&
    power.stats.every((stat) => stat.name && stat.unit && stat.value != null && stat.source),
  );
  const effectivenessComplete = Boolean(
    effectiveness?.source && effectiveness.comparisonKey &&
    (effectiveness.damageDealt != null || effectiveness.kills != null || effectiveness.assistedKills != null || effectiveness.hits != null || effectiveness.supportEvents != null || effectiveness.resourcesGenerated != null || effectiveness.coinsGenerated != null || effectiveness.byEnemyType?.some((item) => item.effectsApplied?.length > 0) || (effectiveness.assessment?.rating && effectiveness.assessment.rating !== "unknown" && effectiveness.assessment.evidence)),
  );
  return { powerComplete, effectivenessComplete };
}

function normalizeSynergyChains(value) {
  if (!Array.isArray(value)) return null;
  return value.map((chain, index) => ({
    id: String(chain.id ?? `synergy-${index + 1}`),
    enemyType: normalizedName(chain.enemyType),
    comparisonKey: chain.comparisonKey == null ? null : String(chain.comparisonKey),
    contributors: Array.isArray(chain.contributors)
      ? chain.contributors.map((item) => ({
          towerId: String(item.towerId ?? ""),
          stage: ["prepare", "amplify", "control", "damage", "economy", "unknown"].includes(item.stage)
            ? item.stage
            : "unknown",
          channels: asNumber(item.channels),
          channelUnit: item.channelUnit == null ? null : String(item.channelUnit),
          effect: String(item.effect ?? ""),
          affectedCount: asNumber(item.affectedCount),
          magnitude: asNumber(item.magnitude),
          unit: item.unit == null ? null : String(item.unit),
          durationSeconds: asNumber(item.durationSeconds),
          source: item.source == null ? null : String(item.source),
          evidence: item.evidence == null ? null : String(item.evidence),
        }))
      : [],
    finisherTowerId: String(chain.finisherTowerId ?? ""),
    eligibleTargets: asNumber(chain.eligibleTargets),
    finishedTargets: asNumber(chain.finishedTargets),
    escapedTargets: asNumber(chain.escapedTargets),
    finishDamage: asNumber(chain.finishDamage),
    attribution: ["observed", "controlled_comparison"].includes(chain.attribution)
      ? chain.attribution
      : "unknown",
    baselineComparisonKey: chain.baselineComparisonKey == null ? null : String(chain.baselineComparisonKey),
    baselineEvidence: chain.baselineEvidence == null ? null : String(chain.baselineEvidence),
    source: chain.source == null ? null : String(chain.source),
    evidence: chain.evidence == null ? null : String(chain.evidence),
    confirmed: asBoolean(chain.confirmed),
    notes: chain.notes == null ? "" : String(chain.notes),
  }));
}

function synergyChainComplete(chain, towerIds = null) {
  const participantIds = [
    ...(chain?.contributors ?? []).map((item) => item.towerId),
    chain?.finisherTowerId,
  ].filter(Boolean);
  return Boolean(
    chain?.id && chain.enemyType && chain.comparisonKey && chain.finisherTowerId &&
    chain.contributors?.length > 0 &&
    chain.contributors.every((item) => item.towerId && item.stage !== "unknown" && item.effect && item.evidence) &&
    chain.source && chain.evidence && chain.confirmed === true &&
    (chain.attribution !== "controlled_comparison" || (chain.baselineComparisonKey && chain.baselineEvidence)) &&
    (towerIds == null || participantIds.every((id) => towerIds.has(id))) &&
    (chain.eligibleTargets != null || chain.finishedTargets != null || chain.escapedTargets != null || chain.finishDamage != null || chain.notes),
  );
}

export function analyzeSynergyChain(chain) {
  if (!chain || typeof chain !== "object") {
    return { status: "INSUFFICIENT_DATA", reason: "No observed synergy chain was supplied." };
  }
  const eligible = asNumber(chain.eligibleTargets);
  const finished = asNumber(chain.finishedTargets);
  const escaped = asNumber(chain.escapedTargets);
  const hasEvidence = Boolean(chain.source && chain.evidence && chain.confirmed === true);
  return {
    status: hasEvidence ? "OBSERVED_CHAIN" : "UNVERIFIED_CHAIN",
    chainId: chain.id ?? null,
    enemyType: chain.enemyType ?? null,
    comparisonKey: chain.comparisonKey ?? null,
    contributors: (chain.contributors ?? []).map((item) => ({
      towerId: item.towerId,
      stage: item.stage,
      channels: item.channels ?? null,
      channelUnit: item.channelUnit ?? null,
      effect: item.effect,
      affectedCount: item.affectedCount ?? null,
      magnitude: item.magnitude ?? null,
      unit: item.unit ?? null,
      durationSeconds: item.durationSeconds ?? null,
    })),
    finisherTowerId: chain.finisherTowerId ?? null,
    eligibleTargets: eligible,
    finishedTargets: finished,
    escapedTargets: escaped,
    finishRate: eligible > 0 && finished != null ? finished / eligible : null,
    escapeRate: eligible > 0 && escaped != null ? escaped / eligible : null,
    finishDamage: asNumber(chain.finishDamage),
    attribution: chain.attribution ?? "unknown",
    baselineComparisonKey: chain.baselineComparisonKey ?? null,
    baselineEvidence: chain.baselineEvidence ?? null,
    interpretation: chain.attribution === "controlled_comparison" && chain.baselineComparisonKey && chain.baselineEvidence
      ? "CONTROLLED_COMPARISON_WITH_RECORDED_BASELINE"
      : "OBSERVED_ASSOCIATION_ONLY",
    evidence: chain.evidence ?? null,
    warning: "A witnessed chain records joint operation, not the causal contribution of each tower. Attribute improvement only after a comparable baseline or controlled comparison; count a target once at chain level, not once per beam.",
  };
}

function auditWeaponData(readback) {
  const towers = Array.isArray(readback?.towers) ? readback.towers : [];
  const perTower = towers.map((tower) => ({
    towerId: tower.id,
    towerType: tower.type,
    role: tower.role,
    investmentCoins: tower.investmentCoins,
    investmentCostSource: tower.investmentCostSource,
    ...sampleCompleteness(tower),
    powerStats: tower.powerProfile?.stats ?? [],
    modifiers: tower.powerProfile?.modifiers,
    accountBonusMultiplier: tower.powerProfile?.accountBonusMultiplier,
    effectiveness: tower.effectiveness,
    synergyLinks: tower.synergyLinks,
  }));
  const blockers = [];
  if (readback?.accountContext?.reviewed !== true || !readback?.accountContext?.evidence) {
    blockers.push("ACCOUNT_BONUS_NOT_REVIEWED");
  }
  if (readback?.accountContext?.balance == null || readback?.accountContext?.bonusMultiplier == null) {
    blockers.push("ACCOUNT_CONTEXT_INCOMPLETE");
  }
  if (!readback?.accountContext?.bonusScope) blockers.push("ACCOUNT_BONUS_SCOPE_UNKNOWN");
  if (!readback?.sampleSource) blockers.push("POWER_SAMPLE_SOURCE_MISSING");
  if (readback?.sampleMoment !== "pre_wave") blockers.push("NO_PRE_WAVE_POWER_SNAPSHOT");
  if (towers.length === 0) blockers.push("NO_TOWERS_TO_AUDIT");
  if (perTower.some((item) => !item.powerComplete)) blockers.push("INCOMPLETE_TOWER_POWER_PROFILE");
  if (perTower.some((item) => item.role === "unknown")) blockers.push("TOWER_ROLE_UNKNOWN");
  if (perTower.some((item) => item.synergyLinks.some((link) => !link.partnerTowerId || !link.effect || !link.evidence))) {
    blockers.push("INCOMPLETE_PLANNED_SYNERGY_LINK");
  }
  if (readback?.synergyObservations?.some((item) => item.confirmed !== true || !item.sourceTowerId || !item.targetTowerId || !item.source || !item.evidence)) {
    blockers.push("UNWITNESSED_SYNERGY_OBSERVATION");
  }
  if (readback?.synergyReviewed !== true) blockers.push("SYNERGY_PLAN_NOT_REVIEWED");
  return {
    sampleMoment: readback?.sampleMoment ?? "unknown",
    sampleSource: readback?.sampleSource ?? null,
    accountContext: readback?.accountContext ?? null,
    towers: perTower,
    synergyObservations: readback?.synergyObservations ?? null,
    synergyChains: readback?.synergyChains ?? null,
    synergyChainAudits: (readback?.synergyChains ?? []).map(analyzeSynergyChain),
    blockers,
    readyForWave: blockers.length === 0,
    note: "Tower levels are not a cross-weapon power scale. Compare only effective measurements with matching units and confirmed modifiers; preserve support and synergy separately.",
  };
}

export function comparePowerProfiles(left, right) {
  if (!left || !right) {
    return { status: "NOT_COMPARABLE", reason: "Both tower profiles are required." };
  }
  const leftProfile = left?.powerProfile;
  const rightProfile = right?.powerProfile;
  if (!sampleCompleteness(left).powerComplete || !sampleCompleteness(right).powerComplete) {
    return { status: "NOT_COMPARABLE", reason: "At least one profile is incomplete or its account bonus was not checked." };
  }

  const rightMetrics = new Map(
    rightProfile.stats
      .filter((stat) => stat.layer === "effective" && stat.includesModifiers === true)
      .map((stat) => [`${stat.name}|${stat.unit}`, stat]),
  );
  const comparisons = leftProfile.stats
    .filter((stat) => stat.layer === "effective" && stat.includesModifiers === true)
    .flatMap((stat) => {
      const match = rightMetrics.get(`${stat.name}|${stat.unit}`);
      if (!match || stat.value == null || match.value == null) return [];
      return [{
        metric: stat.name,
        unit: stat.unit,
        left: { towerId: left.id, type: left.type, value: stat.value },
        right: { towerId: right.id, type: right.type, value: match.value },
        ratio: match.value === 0 ? null : stat.value / match.value,
      }];
    });
  return comparisons.length
    ? { status: "COMPARABLE_EFFECTIVE_METRICS", comparisons, warning: "This compares only the named measured metric; it does not rank area, control, uptime, economy, or synergy." }
    : { status: "NOT_COMPARABLE", reason: "No matching effective stat and unit are present in both profiles." };
}

export function compareEffectiveness(left, right) {
  const a = left?.effectiveness;
  const b = right?.effectiveness;
  if (!a?.source || !b?.source || !a.comparisonKey || a.comparisonKey !== b.comparisonKey || a.scope !== b.scope) {
    return { status: "NOT_COMPARABLE", reason: "Need the same measured wave/combat interval, comparison key, and counter scope." };
  }
  const metrics = ["damageDealt", "kills", "assistedKills", "supportEvents", "resourcesGenerated", "coinsGenerated", "shots", "hits", "misses", "activeSeconds"];
  const comparisons = metrics.flatMap((name) => {
    if (a[name] == null || b[name] == null) return [];
    return [{ metric: name, left: a[name], right: b[name], ratio: b[name] === 0 ? null : a[name] / b[name] }];
  });
  const rightByEnemy = new Map((b.byEnemyType ?? []).map((item) => [item.type, item]));
  for (const leftEnemy of a.byEnemyType ?? []) {
    const rightEnemy = rightByEnemy.get(leftEnemy.type);
    if (!rightEnemy) continue;
    for (const metric of ["damageDealt", "kills", "assistedKills", "supportEvents", "resourcesGenerated", "coinsGenerated"]) {
      if (leftEnemy[metric] == null || rightEnemy[metric] == null) continue;
      comparisons.push({
        enemyType: leftEnemy.type,
        metric,
        left: leftEnemy[metric],
        right: rightEnemy[metric],
        ratio: rightEnemy[metric] === 0 ? null : leftEnemy[metric] / rightEnemy[metric],
      });
    }
  }
  return comparisons.length
    ? { status: "SAME_CONDITIONS_MEASURED", comparisonKey: a.comparisonKey, scope: a.scope, comparisons }
    : { status: "NOT_COMPARABLE", reason: "No matching effectiveness counters were captured." };
}

export function calculateEfficiency(tower) {
  const effect = tower?.effectiveness;
  const investment = asNumber(tower?.investmentCoins);
  if (!effect?.source || !effect.comparisonKey || !["interval", "cumulative"].includes(effect.scope) || investment == null || investment <= 0 || !tower?.investmentCostSource) {
    return { status: "INSUFFICIENT_DATA", reason: "Need a measured combat interval and verified total tower investment cost." };
  }
  const ratios = {
    damagePerCoin: effect.damageDealt == null ? null : effect.damageDealt / investment,
    killsPerCoin: effect.kills == null ? null : effect.kills / investment,
    assistedKillsPerCoin: effect.assistedKills == null ? null : effect.assistedKills / investment,
    supportEventsPerCoin: effect.supportEvents == null ? null : effect.supportEvents / investment,
    generatedCoinsPerInvestedCoin: effect.coinsGenerated == null ? null : effect.coinsGenerated / investment,
    damagePerActiveSecond: effect.damageDealt == null || effect.activeSeconds == null || effect.activeSeconds <= 0
      ? null
      : effect.damageDealt / effect.activeSeconds,
    hitRate: effect.hits == null || effect.shots == null || effect.shots <= 0 ? null : effect.hits / effect.shots,
  };
  return {
    status: Object.values(ratios).some((value) => value != null) ? "MEASURED_EFFICIENCY" : "NO_NUMERIC_EFFICIENCY_METRIC",
    role: tower.role,
    towerId: tower.id,
    towerType: tower.type,
    comparisonKey: effect.comparisonKey,
    scope: effect.scope,
    investmentCoins: investment,
    investmentCostSource: tower.investmentCostSource,
    ratios,
    qualitativeAssessment: effect.assessment,
    warning: "Ratios are comparable only when wave, enemy mix, modifiers, active time, and counter scope are comparable; support value may be represented by assists/effects rather than direct kills.",
  };
}

function cumulativeEffectivenessDelta(previous, current) {
  if (!previous || previous.effectiveness?.scope !== "cumulative" || current.effectiveness?.scope !== "cumulative" ||
      !previous.effectiveness.comparisonKey || previous.effectiveness.comparisonKey !== current.effectiveness.comparisonKey) {
    return null;
  }
  const metrics = ["damageDealt", "kills", "assistedKills", "supportEvents", "resourcesGenerated", "coinsGenerated", "shots", "hits", "misses", "activeSeconds"];
  const deltas = Object.fromEntries(metrics.map((key) => {
    const before = previous.effectiveness[key];
    const after = current.effectiveness[key];
    return [key, before != null && after != null && after >= before ? after - before : null];
  }));
  return Object.values(deltas).some((value) => value != null)
    ? { towerId: current.id, towerType: current.type, comparisonKey: current.effectiveness.comparisonKey, deltas }
    : null;
}

function normalizedName(value) {
  return String(value ?? "").trim().toUpperCase().replace(/[ -]+/g, "_");
}

function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index];
}

function normalizeReadback(input) {
  if (!input || typeof input !== "object") throw new TypeError("Readback must be an object");

  const towers = Array.isArray(input.towers)
    ? input.towers.map((tower, index) => ({
        id: String(tower.id ?? `tower-${index + 1}`),
        type: normalizedName(tower.type),
        role: ["damage", "support", "control", "economy", "hybrid"].includes(tower.role) ? tower.role : "unknown",
        investmentCoins: asNumber(tower.investmentCoins),
        investmentCostSource: tower.investmentCostSource == null ? null : String(tower.investmentCostSource),
        xpLevel: asNumber(tower.xpLevel),
        xpCurrent: asNumber(tower.xpCurrent),
        xpNext: asNumber(tower.xpNext),
        upgradeLevel: asNumber(tower.upgradeLevel),
        pendingSkillChoice: asBoolean(tower.pendingSkillChoice),
        chosenSkills: Array.isArray(tower.chosenSkills) ? tower.chosenSkills.map(String) : [],
        target: tower.target == null ? null : String(tower.target),
        damagePerSecond: asNumber(tower.damagePerSecond),
        exposureSeconds: asNumber(tower.exposureSeconds),
        canReachWavePath: asBoolean(tower.canReachWavePath),
        powerProfile: normalizePowerProfile(tower.powerProfile),
        effectiveness: normalizeEffectiveness(tower.effectiveness),
        synergyLinks: Array.isArray(tower.synergyLinks)
          ? tower.synergyLinks.map((link) => ({
              partnerTowerId: String(link.partnerTowerId ?? ""),
              direction: ["supports", "benefits_from", "combined"].includes(link.direction) ? link.direction : "unknown",
              effect: String(link.effect ?? ""),
              evidence: link.evidence == null ? null : String(link.evidence),
            }))
          : [],
      }))
    : null;

  const nextWaves = Array.isArray(input.nextWaves)
    ? input.nextWaves.map((wave) => ({
        wave: asNumber(wave.wave),
        enemies: Array.isArray(wave.enemies)
          ? wave.enemies.map((enemy) => ({
              type: normalizedName(enemy.type),
              count: asNumber(enemy.count),
              hp: asNumber(enemy.hp),
              speed: asNumber(enemy.speed),
              armor: asNumber(enemy.armor),
            }))
          : null,
      }))
    : null;

  return {
    levelId: input.levelId == null ? null : String(input.levelId),
    wave: asNumber(input.wave),
    lives: asNumber(input.lives),
    startLives: asNumber(input.startLives),
    coins: asNumber(input.coins),
    score: asNumber(input.score),
    paused: asBoolean(input.paused),
    gameSpeed: asNumber(input.gameSpeed),
    autoWave: asBoolean(input.autoWave),
    activeAbilityTargetMode: asBoolean(input.activeAbilityTargetMode),
    pendingSkillChoices: Array.isArray(input.pendingSkillChoices)
      ? input.pendingSkillChoices.map((choice) => ({
          towerId: String(choice.towerId ?? ""),
          towerType: normalizedName(choice.towerType),
          options: Array.isArray(choice.options) ? choice.options.map(String) : [],
        }))
      : towers?.filter((tower) => tower.pendingSkillChoice === true).map((tower) => ({
          towerId: tower.id,
          towerType: tower.type,
          options: [],
        })) ?? null,
    activeAbilities: Array.isArray(input.activeAbilities)
      ? input.activeAbilities.map((ability) => ({
          name: String(ability.name ?? ""),
          charges: asNumber(ability.charges),
          ready: asBoolean(ability.ready),
        }))
      : null,
    accountContext: {
      reviewed: asBoolean(input.accountContext?.reviewed),
      balance: asNumber(input.accountContext?.balance),
      balanceUnit: input.accountContext?.balanceUnit == null ? null : String(input.accountContext.balanceUnit),
      bonusMultiplier: asNumber(input.accountContext?.bonusMultiplier),
      bonusScope: input.accountContext?.bonusScope == null ? null : String(input.accountContext.bonusScope),
      evidence: input.accountContext?.evidence == null ? null : String(input.accountContext.evidence),
    },
    synergyObservations: Array.isArray(input.synergyObservations)
      ? input.synergyObservations.map((item) => ({
          sourceTowerId: String(item.sourceTowerId ?? ""),
          targetTowerId: String(item.targetTowerId ?? ""),
          enemyType: normalizedName(item.enemyType),
          effect: String(item.effect ?? ""),
          affectedCount: asNumber(item.affectedCount),
          assistedKills: asNumber(item.assistedKills),
          damageContribution: asNumber(item.damageContribution),
          magnitude: asNumber(item.magnitude),
          unit: item.unit == null ? null : String(item.unit),
          durationSeconds: asNumber(item.durationSeconds),
          confirmed: asBoolean(item.confirmed),
          source: item.source == null ? null : String(item.source),
          evidence: item.evidence == null ? null : String(item.evidence),
        }))
      : null,
    synergyChains: normalizeSynergyChains(input.synergyChains),
    synergyReviewed: asBoolean(input.synergyReviewed),
    towers,
    nextWaves,
    buildPreviewType: input.buildPreviewType == null ? null : normalizedName(input.buildPreviewType),
    buildPreviewCost: asNumber(input.buildPreviewCost),
    sampleMoment: ["decision_checkpoint", "pre_wave", "wave_running", "post_wave", "after_upgrade", "after_skill", "after_modifier", "between_waves"].includes(input.sampleMoment)
      ? input.sampleMoment
      : "unknown",
    sampleSource: input.sampleSource == null ? null : String(input.sampleSource),
    currentMenu: input.currentMenu == null ? null : String(input.currentMenu),
    confidence: asNumber(input.confidence),
    notes: input.notes == null ? "" : String(input.notes),
  };
}

function observationRecord(windowState) {
  const screenshot = windowState.screenshots?.[0];
  if (!screenshot?.id) throw new Error("No current screenshot id; observe again before acting");
  return {
    id: randomUUID(),
    capturedAt: Date.now(),
    screenshotId: screenshot.id,
    width: screenshot.width ?? null,
    height: screenshot.height ?? null,
    window: windowState.window,
    accessibilityAvailable: windowState.accessibility != null,
    accessibilityTreeLines: typeof windowState.accessibility?.tree === "string"
      ? windowState.accessibility.tree.split(/\r?\n/).filter(Boolean).length
      : 0,
    accessibilityDocumentTextLength: typeof windowState.accessibility?.document_text === "string"
      ? windowState.accessibility.document_text.length
      : 0,
    screenshotCount: windowState.screenshots?.length ?? 0,
  };
}

export async function loadDamageMatrix(filePath = DEFAULT_DAMAGE_MATRIX) {
  const raw = await readFile(filePath, "utf8");
  const matrix = JSON.parse(raw);
  if (!Array.isArray(matrix.columns) || !matrix.values || typeof matrix.values !== "object") {
    throw new Error("Damage matrix has an unexpected schema");
  }
  return {
    filePath,
    sha256: createHash("sha256").update(raw).digest("hex"),
    columns: matrix.columns.map(normalizedName),
    values: Object.fromEntries(
      Object.entries(matrix.values).map(([enemy, row]) => [normalizedName(enemy), row]),
    ),
  };
}

/**
 * Reports enemy matchup multipliers beside, but separate from, the tower's
 * measured power, effectiveness, role, and synergy evidence.
 */
export function matchupAudit(readback, waveOffset, matrix) {
  if (!matrix?.columns || !matrix?.values) throw new Error("Load a verified damage matrix first");
  const wave = readback?.nextWaves?.[waveOffset];
  if (!wave?.enemies || !Array.isArray(readback.towers)) {
    return { status: "INSUFFICIENT_READBACK", waveOffset };
  }

  const findings = wave.enemies.map((enemy) => {
    const enemyType = normalizedName(enemy.type);
    const row = matrix.values[enemyType];
    if (!row) return { enemyType, count: enemy.count, status: "UNKNOWN_ENEMY_TYPE" };

    const towerMatchups = readback.towers.map((tower) => {
      const column = matrix.columns.indexOf(normalizedName(tower.type));
      const multiplier = column < 0 ? null : asNumber(row[column]);
      const effectivenessForEnemy = tower.effectiveness?.byEnemyType?.find((item) => item.type === enemyType) ?? null;
      return {
        towerId: tower.id,
        towerType: tower.type,
        role: tower.role,
        multiplier,
        canReachWavePath: tower.canReachWavePath,
        powerProfileComplete: sampleCompleteness(tower).powerComplete,
        efficiency: calculateEfficiency(tower),
        effectivePowerStats: (tower.powerProfile?.stats ?? []).filter(
          (stat) => stat.layer === "effective" && stat.includesModifiers === true,
        ),
        measuredEffectiveness: effectivenessForEnemy,
        synergyLinks: tower.synergyLinks,
      };
    });

    const directDamageCandidates = towerMatchups.filter(
      (item) => item.role !== "support" && item.role !== "control" && item.multiplier > 0 &&
        item.powerProfileComplete &&
        item.effectivePowerStats.some((stat) => ["damage", "damage_per_second", "damage_per_shot", "dps"].includes(stat.name)) &&
        item.canReachWavePath === true,
    );
    const observedSynergies = (readback.synergyObservations ?? []).filter((item) => item.enemyType === enemyType);
    const synergyTowerIds = new Set(observedSynergies.flatMap((item) => [item.sourceTowerId, item.targetTowerId]));
    const supportContributors = towerMatchups.filter(
      (item) => ["support", "control", "hybrid"].includes(item.role) || item.synergyLinks.length > 0 ||
        item.measuredEffectiveness?.assistedKills != null || item.measuredEffectiveness?.supportEvents != null ||
        synergyTowerIds.has(item.towerId),
    );
    return {
      enemyType,
      count: enemy.count,
      status: directDamageCandidates.length ? "DIRECT_DAMAGE_CANDIDATES" : "NO_MEASURED_DIRECT_DAMAGE_CANDIDATE",
      directDamageCandidates: directDamageCandidates.map((item) => item.towerId),
      supportContributors: supportContributors.map((item) => item.towerId),
      observedSynergies,
      towerMatchups,
    };
  });

  return {
    status: "MATCHUP_ONLY",
    source: { path: matrix.filePath, sha256: matrix.sha256 },
    wave: wave.wave,
    findings,
    warning: "Matchup multipliers do not include all boosts and do not measure kills. Support, debuffs, exposure, and synergy are reported separately; an unmeasured tower is unknown, not ineffective.",
  };
}

export function createInfinitodeController({
  sky,
  journalPath = DEFAULT_JOURNAL,
  captureDirectory = DEFAULT_CAPTURE_DIR,
  persistScreenshots = true,
  activateOnAttach = false,
  maxObservationAgeMs = 8000,
  maxPausedObservationAgeMs = 30000,
  maxGameSpeed = 1,
  resetAfterLostLives = 20,
  minimumWaveHorizon = 3,
} = {}) {
  if (!sky) throw new Error("Pass the @oai/sky client from the Computer Use node_repl");

  const sessionId = randomUUID();
  const captureRunDirectory = path.join(captureDirectory, sessionId);
  const screenshotArtifactsByHash = new Map();
  let selectedApp = null;
  let targetWindow = null;
  let latestObservation = null;
  let latestReadback = null;
  let pendingAction = null;
  let awaitingPostWave = null;

  async function journal(event) {
    await mkdir(path.dirname(journalPath), { recursive: true });
    await appendFile(
      journalPath,
      `${JSON.stringify({ timestamp: isoNow(), sessionId, ...event })}\n`,
      "utf8",
    );
  }

  async function readEvents() {
    try {
      const content = await readFile(journalPath, "utf8");
      return content
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      throw error;
    }
  }

  async function persistObservationScreenshots(observationId, screenshots = []) {
    if (!persistScreenshots) return [];
    const saved = [];
    await mkdir(captureRunDirectory, { recursive: true });
    for (let index = 0; index < screenshots.length; index += 1) {
      const screenshot = screenshots[index];
      const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/s.exec(
        screenshot?.url ?? "",
      );
      if (!match) {
        saved.push({
          screenshotId: screenshot?.id ?? null,
          status: "UNSUPPORTED_IMAGE_DATA_URL",
        });
        continue;
      }
      const mimeType = match[1];
      const bytes = Buffer.from(match[2], "base64");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      let artifact = screenshotArtifactsByHash.get(sha256);
      const deduplicated = artifact != null;
      if (!artifact) {
        const extension = mimeType === "image/jpeg" ? "jpg" : mimeType.slice("image/".length);
        const z = Number.isFinite(screenshot.zIndex) ? `-z${screenshot.zIndex}` : "";
        const filePath = path.join(
          captureRunDirectory,
          `obs-${observationId.slice(0, 8)}-screen-${String(index + 1).padStart(2, "0")}${z}-${sha256.slice(0, 12)}.${extension}`,
        );
        await writeFile(filePath, bytes, { flag: "wx" });
        artifact = { path: filePath, sha256, mimeType, byteLength: bytes.length };
        screenshotArtifactsByHash.set(sha256, artifact);
      }
      saved.push({
        screenshotId: screenshot.id,
        zIndex: screenshot.zIndex ?? null,
        width: screenshot.width ?? null,
        height: screenshot.height ?? null,
        originX: screenshot.originX ?? null,
        originY: screenshot.originY ?? null,
        ...artifact,
        deduplicated,
        status: "SAVED",
      });
    }
    return saved;
  }

  async function attach({ launchIfMissing = false } = {}) {
    let apps = await sky.list_apps();
    const isGameExecutable = (value) =>
      /(?:^|[\\/])infinitode-2\.exe$/i.test(String(value ?? "").replace(/^process:/i, ""));
    const findGameApp = (entries) => entries.find((item) =>
      isGameExecutable(item.id) || item.windows?.some((window) => isGameExecutable(window.app)),
    ) ?? entries.find((item) =>
      item.id === "steam://rungameid/937310" || item.displayName?.trim().toLowerCase() === "infinitode 2",
    );
    let app = findGameApp(apps);
    if (!app) throw new Error("Infinitode 2 is not listed by Windows Computer Use");

    let windows = app.windows ?? [];
    if (windows.length === 0 && launchIfMissing !== true) {
      throw new Error("GAME_NOT_OPEN: open Infinitode 2, then call attach() again");
    }
    let launchedByController = false;
    if (windows.length === 0) {
      await sky.launch_app({ app: app.id });
      launchedByController = true;
      apps = await sky.list_apps();
      app = findGameApp(apps);
      windows = app?.windows ?? [];
      if (windows.length === 0) throw new Error("Game launch did not expose a targetable window");
    }
    if (windows.length !== 1) {
      throw new Error(`Expected one Infinitode 2 window; found ${windows.length}`);
    }

    selectedApp = app;
    const returnedWindow = windows[0];
    targetWindow = await sky.get_window({
      id: returnedWindow.id,
      app: returnedWindow.app ?? app.id,
    });
    if (activateOnAttach) await sky.activate_window({ window: targetWindow });
    await journal({
      type: "ATTACHED",
      appId: app.id,
      windowId: targetWindow.id,
      launchedByController,
      activatedOnAttach: activateOnAttach,
    });
    return { appId: app.id, window: targetWindow, launchedByController };
  }

  async function observe() {
    if (!targetWindow) throw new Error("Call attach() before observe()");
    const captureStartedAt = Date.now();
    const state = await sky.get_window_state({
      window: targetWindow,
      include_screenshot: true,
      include_text: true,
    });
    targetWindow = state.window;
    latestObservation = observationRecord(state);
    let captureArtifacts = [];
    try {
      captureArtifacts = await persistObservationScreenshots(
        latestObservation.id,
        state.screenshots ?? [],
      );
    } catch (error) {
      await journal({
        type: "SCREENSHOT_PERSIST_FAILED",
        observationId: latestObservation.id,
        error: String(error?.message ?? error),
      });
    }
    if (pendingAction) pendingAction.afterObservationId = latestObservation.id;
    latestReadback = null;

    await journal({
      type: "OBSERVATION",
      observationId: latestObservation.id,
      captureDurationMs: Date.now() - captureStartedAt,
      windowId: targetWindow.id,
      screenshotId: latestObservation.screenshotId,
      width: latestObservation.width,
      height: latestObservation.height,
      accessibilityAvailable: latestObservation.accessibilityAvailable,
      accessibilityTreeLines: latestObservation.accessibilityTreeLines,
      accessibilityDocumentTextLength: latestObservation.accessibilityDocumentTextLength,
      screenshotCount: latestObservation.screenshotCount,
      captureArtifacts,
    });

    return {
      ...state,
      controllerObservationId: latestObservation.id,
      capturedAt: latestObservation.capturedAt,
      captureArtifacts,
    };
  }

  async function recordReadback(observationId, input) {
    if (!latestObservation || observationId !== latestObservation.id) {
      throw new Error("Readback must refer to the latest observation id");
    }
    const previousReadback = latestReadback;
    const normalized = normalizeReadback(input);
    latestReadback = {
      observationId,
      readAt: Date.now(),
      ...normalized,
    };
    await journal({ type: "STATE_READBACK", ...latestReadback });
    const weaponAudit = auditWeaponData(latestReadback);
    await journal({
      type: "WEAPON_POWER_AND_EFFECTIVENESS_SAMPLE",
      observationId,
      levelId: latestReadback.levelId,
      wave: latestReadback.wave,
      sampleMoment: latestReadback.sampleMoment,
      sampleSource: latestReadback.sampleSource,
      accountContext: latestReadback.accountContext,
      towers: weaponAudit.towers,
      synergyObservations: weaponAudit.synergyObservations,
      synergyChains: weaponAudit.synergyChains,
      synergyChainAudits: weaponAudit.synergyChainAudits,
      synergyReviewed: latestReadback.synergyReviewed,
      audit: weaponAudit,
    });
    const deltas = latestReadback.towers?.flatMap((tower) => {
      const previousTower = previousReadback?.towers?.find((candidate) => candidate.id === tower.id);
      const sameInterval = previousReadback?.levelId === latestReadback.levelId && previousReadback?.wave === latestReadback.wave;
      const delta = sameInterval ? cumulativeEffectivenessDelta(previousTower, tower) : null;
      return delta ? [delta] : [];
    }) ?? [];
    if (deltas.length > 0) {
      await journal({
        type: "WEAPON_EFFECTIVENESS_DELTA",
        observationId,
        levelId: latestReadback.levelId,
        wave: latestReadback.wave,
        sampleMoment: latestReadback.sampleMoment,
        deltas,
      });
    }
    if (awaitingPostWave && latestReadback.sampleMoment === "post_wave") {
      const effectKeys = new Set(latestReadback.towers?.map((tower) => tower.effectiveness?.comparisonKey).filter(Boolean) ?? []);
      const effectScopes = new Set(latestReadback.towers?.map((tower) => tower.effectiveness?.scope).filter((scope) => scope && scope !== "unknown") ?? []);
      const synergiesAreWitnessed = latestReadback.synergyObservations?.every((item) =>
        item.confirmed === true && item.sourceTowerId && item.targetTowerId && item.source && item.evidence,
      ) === true;
      const observedTowerIds = new Set(latestReadback.towers?.map((tower) => tower.id) ?? []);
      const synergyChainsAreRecorded = Array.isArray(latestReadback.synergyChains) &&
        latestReadback.synergyChains.every((chain) => synergyChainComplete(chain, observedTowerIds));
      const measurementComplete = latestReadback.towers?.length > 0 &&
        latestReadback.towers.every((tower) => sampleCompleteness(tower).effectivenessComplete) &&
        effectKeys.size === 1 && effectScopes.size === 1 &&
        latestReadback.synergyReviewed === true && latestReadback.synergyObservations != null && synergiesAreWitnessed && synergyChainsAreRecorded;
      const expectedWaveMatches = awaitingPostWave.wave == null || latestReadback.wave === awaitingPostWave.wave;
      if (latestReadback.levelId === awaitingPostWave.levelId && expectedWaveMatches && measurementComplete) {
        await journal({
          type: "WAVE_EFFECTIVENESS_RECORDED",
          levelId: latestReadback.levelId,
          wave: latestReadback.wave,
          expectedWave: awaitingPostWave.wave,
          observationId,
          sampleSource: latestReadback.sampleSource,
          towerCount: latestReadback.towers.length,
          synergyObservations: latestReadback.synergyObservations,
          synergyChains: latestReadback.synergyChains,
          synergyChainAudits: latestReadback.synergyChains.map(analyzeSynergyChain),
        });
        awaitingPostWave = null;
      }
    }
    return safetyReport();
  }

  function safetyReport() {
    if (!latestObservation || !latestReadback) {
      return { status: "NEEDS_OBSERVATION_AND_READBACK", blockers: ["No structured current state"] };
    }
    const blockers = [];
    const warnings = [];
    const observationAgeMs = Date.now() - latestObservation.capturedAt;
    const allowedAgeMs = latestReadback.paused === true ? maxPausedObservationAgeMs : maxObservationAgeMs;
    if (observationAgeMs > allowedAgeMs) blockers.push("STALE_OBSERVATION");
    if (latestReadback.observationId !== latestObservation.id) blockers.push("READBACK_NOT_CURRENT");

    const state = latestReadback;
    const livesLost = state.startLives != null && state.lives != null ? Math.max(0, state.startLives - state.lives) : null;
    if (livesLost == null) blockers.push("LIFE_LOSS_BASELINE_UNKNOWN");
    if (livesLost != null && livesLost >= resetAfterLostLives) blockers.push("RESET_THRESHOLD_REACHED");
    if (state.levelId == null) warnings.push("LEVEL_ID_UNCONFIRMED");
    if (state.wave == null || state.lives == null || state.coins == null) warnings.push("CORE_STATE_INCOMPLETE");
    if (state.nextWaves == null || state.nextWaves.length < minimumWaveHorizon) {
      warnings.push("WAVE_HORIZON_TOO_SHORT");
    }
    if (state.paused !== true) warnings.push("GAME_NOT_PAUSED");
    if (state.gameSpeed == null) warnings.push("GAME_SPEED_UNKNOWN");
    else if (state.gameSpeed > maxGameSpeed) warnings.push("GAME_SPEED_ABOVE_SAFE_LIMIT");
    if (state.autoWave !== false) warnings.push("AUTO_WAVE_NOT_CONFIRMED_OFF");
    if (state.activeAbilityTargetMode === true) warnings.push("ABILITY_TARGET_MODE_ACTIVE");
    if (state.towers == null) warnings.push("TOWER_ROSTER_UNKNOWN");
    if (state.sampleMoment === "unknown") warnings.push("WEAPON_SAMPLE_MOMENT_UNKNOWN");
    if (state.accountContext?.reviewed !== true) warnings.push("ACCOUNT_BONUS_NOT_REVIEWED");
    if (state.accountContext?.balance == null || state.accountContext?.bonusMultiplier == null) warnings.push("ACCOUNT_CONTEXT_INCOMPLETE");
    if (!state.sampleSource) warnings.push("WEAPON_SAMPLE_SOURCE_MISSING");
    if (state.towers?.some((tower) => !sampleCompleteness(tower).powerComplete)) warnings.push("WEAPON_POWER_PROFILE_INCOMPLETE");
    if (state.towers?.some((tower) => !sampleCompleteness(tower).effectivenessComplete)) warnings.push("WEAPON_EFFECTIVENESS_NOT_MEASURED");
    if (!state.synergyObservations) warnings.push("SYNERGY_NOT_RECORDED");
    if (state.synergyReviewed !== true) warnings.push("SYNERGY_PLAN_NOT_REVIEWED");
    if (pendingAction) blockers.push("PREVIOUS_ACTION_NOT_RESOLVED");
    if (awaitingPostWave) blockers.push("WAVE_EFFECTIVENESS_NOT_RECORDED");

    return {
      status: blockers.length ? "HOLD" : warnings.length ? "CAUTION" : "READY_FOR_ONE_ACTION",
      blockers,
      warnings,
      observationAgeMs,
      allowedObservationAgeMs: allowedAgeMs,
      livesLost,
      current: {
        levelId: state.levelId,
        wave: state.wave,
        lives: state.lives,
        coins: state.coins,
        score: state.score,
        paused: state.paused,
        gameSpeed: state.gameSpeed,
        autoWave: state.autoWave,
      },
    };
  }

  function decisionPlan() {
    if (!latestObservation || !latestReadback) {
      return {
        status: "HOLD",
        next: "Zrób świeżą obserwację i odczytaj ekran do struktury danych.",
        checklist: [],
      };
    }

    const state = latestReadback;
    const livesLost = state.startLives != null && state.lives != null ? Math.max(0, state.startLives - state.lives) : null;
    if (pendingAction) {
      return {
        status: "RESOLVE_PREVIOUS_ACTION",
        next: "Odczytaj skutek poprzedniego ruchu i rozstrzygnij go przed następnym kliknięciem.",
        actionId: pendingAction.actionId,
        checklist: [],
      };
    }
    if (livesLost != null && livesLost >= resetAfterLostLives) {
      return {
        status: "RESET_THRESHOLD_REACHED",
        next: "Wstrzymaj strategię; osiągnięto próg utraty żyć. Potwierdź ekran restartu i zapisz wynik partii.",
        livesLost,
        checklist: [],
      };
    }
    if (awaitingPostWave) {
      return {
        status: "CAPTURE_POST_WAVE_PERFORMANCE",
        next: `Zapisz skuteczność wszystkich wież i synergie po fali ${awaitingPostWave.wave ?? "ostatniej"}, zanim uruchomisz następną.`,
        expectedWave: awaitingPostWave.wave,
        checklist: [],
      };
    }

    const checklist = [];
    if (state.startLives == null) checklist.push({ priority: 1, item: "Odczytaj bazową liczbę żyć, aby sterownik mógł pilnować progu restartu." });
    if (state.paused !== true) checklist.push({ priority: 1, item: "Zatrzymaj grę na pauzie przed decyzją taktyczną." });
    if (state.gameSpeed == null) checklist.push({ priority: 1, item: "Odczytaj prędkość gry; nie zgaduj jej." });
    else if (state.gameSpeed > maxGameSpeed) checklist.push({ priority: 1, item: "Zwolnij do skonfigurowanego limitu przed ruchem taktycznym." });
    if (state.autoWave !== false) checklist.push({ priority: 1, item: "Wyłącz AUTO i potwierdź zmianę na świeżym zrzucie." });

    if (state.activeAbilityTargetMode === true) {
      checklist.push({ priority: 2, item: "Umiejętność czeka na cel: wybierz potwierdzony punkt na ścieżce, zanim zrobisz coś innego." });
    }
    if ((state.pendingSkillChoices ?? []).length > 0) {
      checklist.push({
        priority: 2,
        item: "Rozstrzygnij świecące wybory umiejętności wież; nie utożsamiaj ich z poziomem XP ani płatnym ulepszeniem.",
        choices: state.pendingSkillChoices,
      });
    }
    if (!state.nextWaves || state.nextWaves.length < minimumWaveHorizon) {
      checklist.push({ priority: 3, item: `Odczytaj co najmniej ${minimumWaveHorizon} następne fale, zanim zdecydujesz o przyspieszeniu.` });
    }
    if (state.sampleMoment !== "pre_wave") {
      checklist.push({ priority: 3, item: "Przed falą zapisz migawkę mocy każdej wieży: bazę, wartość efektywną, wszystkie modyfikatory i bonus konta." });
    }
    if (state.accountContext?.reviewed !== true || state.accountContext?.balance == null || state.accountContext?.bonusMultiplier == null || !state.accountContext?.bonusScope) {
      checklist.push({ priority: 3, item: "Sprawdź zasób konta i mnożnik bonusu; zapisz czy x6 obejmuje tę wieżę, czy nie." });
    }
    if (state.towers == null) {
      checklist.push({ priority: 3, item: "Zrób pełny przegląd wszystkich wież: zasięg, cel, XP, umiejętności i płatny poziom." });
    } else {
      for (const tower of state.towers) {
        const completeness = sampleCompleteness(tower);
        if (tower.investmentCoins == null || !tower.investmentCostSource) {
          checklist.push({ priority: 4, item: `Zapisz całkowity koszt ${tower.type} (${tower.id}), łącznie z ulepszeniami, aby policzyć skuteczność na monetę.` });
        }
        if (!completeness.powerComplete) {
          checklist.push({ priority: 3, item: `Uzupełnij moc ${tower.type} (${tower.id}): bazę, efekt, perki, wzmocnienia, bonus konta i źródło odczytu.` });
        }
        if (!completeness.effectivenessComplete) {
          checklist.push({ priority: 4, item: `Po walce zapisz skuteczność ${tower.type} (${tower.id}) dla porównywalnej fali i składu wrogów.` });
        }
        if (tower.canReachWavePath === false) {
          checklist.push({ priority: 2, item: `Sprawdź zasięg ${tower.type} (${tower.id}); odczyt wskazuje brak pokrycia ścieżki.` });
        }
        if (tower.pendingSkillChoice === true) {
          checklist.push({ priority: 2, item: `Rozstrzygnij wybór umiejętności wieży ${tower.type} (${tower.id}).` });
        }
        if (tower.xpLevel != null || tower.xpCurrent != null || tower.xpNext != null) {
          checklist.push({
            priority: 4,
            item: `Zapisz osobno postęp XP ${tower.type} (${tower.id}) i płatny poziom ${tower.upgradeLevel ?? "nieznany"}; sprawdź, czy próg umiejętności już odblokowano.`,
          });
        }
        if (tower.role === "support" || tower.role === "control" || tower.synergyLinks.length > 0) {
          checklist.push({ priority: 4, item: `Mierz wkład wspierający ${tower.type} (${tower.id}) osobno od zabójstw: osłabienia, spowolnienia, ogłuszenia i asysty.` });
        }
      }
    }
    if (state.synergyReviewed !== true) {
      checklist.push({ priority: 3, item: "Przed falą sprawdź pary wież: kto przygotowuje cel, kto go dobija; zapisz też świadomy brak synergii." });
    } else if ((!state.synergyObservations || state.synergyObservations.length === 0) && state.sampleMoment !== "post_wave") {
      checklist.push({ priority: 4, item: "Po fali zmierz, czy zaplanowane osłabienia, wiązki i asysty faktycznie pomogły wieży kończącej atak." });
    }
    if (state.coins != null && state.coins > 0) {
      checklist.push({
        priority: 4,
        item: "Porównaj dostępne teraz budowy i ulepszenia z trzema następnymi falami; nie przetrzymuj monet bez sprawdzenia użytecznej inwestycji.",
      });
    }
    if (state.nextWaves?.length >= minimumWaveHorizon && (state.pendingSkillChoices ?? []).length === 0 && state.activeAbilityTargetMode !== true) {
      checklist.push({ priority: 5, item: "Przed następną falą sprawdź pokrycie typów wrogów, ustawienia celu i koszt/efekt proponowanego ruchu." });
    }

    checklist.sort((a, b) => a.priority - b.priority);
    return {
      status: checklist.some((item) => item.priority <= 2) ? "HANDLE_PRIORITY_ITEMS" : "REVIEW_BEFORE_NEXT_WAVE",
      next: checklist[0]?.item ?? "Odczyt jest kompletny; przygotuj jedną decyzję z uzasadnieniem i oczekiwanym skutkiem.",
      livesLost,
      checklist,
      note: "To plan kontrolny, nie automatyczna rekomendacja wieży. Dopasowanie wymaga aktualnej planszy, fal, zasięgów i widocznych perków.",
    };
  }

  function checkAction(action) {
    if (!action || typeof action !== "object") throw new TypeError("Action must be an object");
    if (!ALLOWED_INTENTS.has(action.intent)) throw new Error(`Unknown action intent: ${action.intent}`);
    if (!action.reason || !action.expectedChange) {
      throw new Error("Every action needs a reason and an expected visible change");
    }
    if (!latestObservation || !latestReadback) throw new Error("Observe and record a structured readback first");
    if (latestReadback.observationId !== latestObservation.id) throw new Error("Readback is not from the latest screenshot");
    const observationAgeMs = Date.now() - latestObservation.capturedAt;
    const allowedAgeMs = latestReadback.paused === true ? maxPausedObservationAgeMs : maxObservationAgeMs;
    if (observationAgeMs > allowedAgeMs) throw new Error("Observation is stale; capture again and re-read the state");
    if (pendingAction) throw new Error("Resolve the previous action before issuing another one");

    if (action.kind === "click") {
      if (!Number.isFinite(action.x) || !Number.isFinite(action.y)) throw new Error("Click requires current screenshot coordinates");
      if (latestObservation.width != null && (action.x < 0 || action.x >= latestObservation.width)) throw new Error("Click X is outside the current screenshot");
      if (latestObservation.height != null && (action.y < 0 || action.y >= latestObservation.height)) throw new Error("Click Y is outside the current screenshot");
    } else if (action.kind === "key") {
      if (typeof action.key !== "string" || !action.key.trim()) throw new Error("Key action requires a key name");
      if (/(^|[+\s])(meta|windows?|win|cmd|command|super|os)([+\s]|$)/i.test(action.key)) {
        throw new Error("Windows-key chords are disabled in this controller");
      }
    } else {
      throw new Error("Only one click or one key press is allowed per action");
    }

    const state = latestReadback;
    const isPause = action.intent === "pause";
    const livesLost = state.startLives != null && state.lives != null ? Math.max(0, state.startLives - state.lives) : null;
    const isEmergencyControl = CONTROL_INTENTS.has(action.intent) ||
      (action.intent === "open_restart" && livesLost != null && livesLost >= resetAfterLostLives);

    if (livesLost != null && livesLost >= resetAfterLostLives && !["open_restart", "restart", "pause"].includes(action.intent)) {
      throw new Error("RESET_THRESHOLD_REACHED: no more strategic actions are allowed");
    }
    if (isPause && (state.paused !== false || action.pauseControlConfirmed !== true)) {
      throw new Error("Pause action requires a live game and a pause control identified on the current screenshot");
    }
    if (action.intent === "resume" && (state.paused !== true || action.resumeControlConfirmed !== true)) {
      throw new Error("Resume requires a confirmed pause state and the visible resume control");
    }
    if (!isPause && !isEmergencyControl && state.paused !== true) {
      throw new Error("Strategic actions are blocked unless the game is confirmed paused");
    }
    if (!isPause && !isEmergencyControl && (state.levelId == null || state.wave == null || state.lives == null)) {
      throw new Error("Confirm the current level, wave, and lives before a strategic action");
    }
    if (!isPause && !isEmergencyControl && state.startLives == null) {
      throw new Error("Confirm the starting lives so the 20-life reset rule can be enforced");
    }
    if (!isEmergencyControl && state.gameSpeed == null) throw new Error("Game speed is unknown");
    if (!isEmergencyControl && state.gameSpeed > maxGameSpeed) throw new Error("Game speed is above the configured safe limit");
    if (!isEmergencyControl && state.autoWave !== false) {
      throw new Error("Confirm AUTO off before this action");
    }

    const pendingSkills = state.pendingSkillChoices ?? [];
    if (pendingSkills.length > 0 && !["choose_tower_skill", "pause"].includes(action.intent)) {
      throw new Error("Resolve the available tower skill choice before continuing");
    }
    if (state.activeAbilityTargetMode === true && action.intent !== "ability_target") {
      throw new Error("Ability targeting is active; only a confirmed map-target click is allowed");
    }

    if (action.intent === "disable_auto" && (state.autoWave !== true || action.autoControlConfirmed !== true)) {
      throw new Error("AUTO must be visibly active and its control must be confirmed from this screenshot");
    }
    if (action.intent === "slow_down" && action.speedControlConfirmed !== true) {
      throw new Error("Speed control must be identified on the latest screenshot");
    }
    if (action.intent === "advance_wave") {
      if (awaitingPostWave) throw new Error(`Capture post-wave effectiveness for wave ${awaitingPostWave.wave ?? "the last wave"} before advancing again`);
      if (!state.nextWaves || state.nextWaves.length < minimumWaveHorizon) throw new Error("Read at least three upcoming waves before advancing");
      if (state.pendingSkillChoices?.length) throw new Error("A tower skill choice is pending");
      if (state.activeAbilityTargetMode === true) throw new Error("Exit ability targeting before advancing");
      const weaponAudit = auditWeaponData(state);
      if (!weaponAudit.readyForWave) {
        throw new Error(`Pre-wave power audit incomplete: ${weaponAudit.blockers.join(", ")}`);
      }
    }
    if (action.intent === "select_build_platform" && action.emptyTileConfirmed !== true) {
      throw new Error("Confirm the selected platform is empty on the current screenshot");
    }
    if (["preview_tower", "confirm_tower_build"].includes(action.intent)) {
      if (!action.towerType || action.towerNameConfirmed !== true) throw new Error("Confirm the tower name from the visible UI");
      if (action.costConfirmed !== true || !Number.isFinite(action.cost) || state.coins == null || action.cost > state.coins) {
        throw new Error("Confirm the visible tower cost; it must not exceed current coins");
      }
    }
    if (action.intent === "confirm_tower_build" && state.buildPreviewType !== normalizedName(action.towerType)) {
      throw new Error("The visible tower preview does not match the requested type");
    }
    if (action.intent === "confirm_tower_build" && state.buildPreviewCost !== action.cost) {
      throw new Error("The visible build preview cost does not match the confirmed cost");
    }
    if (action.intent === "upgrade_tower") {
      const tower = state.towers?.find((item) => item.id === String(action.towerId));
      if (!tower || tower.upgradeLevel == null) throw new Error("Target tower and its paid upgrade level are unconfirmed");
      if (action.costConfirmed !== true || !Number.isFinite(action.cost) || state.coins == null || action.cost > state.coins) {
        throw new Error("Confirm the visible upgrade cost; it must not exceed current coins");
      }
      if (action.towerNameConfirmed !== true) throw new Error("Confirm the selected tower name on the current screenshot");
    }
    if (["sell_tower", "set_tower_target"].includes(action.intent)) {
      const tower = state.towers?.find((item) => item.id === String(action.towerId));
      if (!tower || tower.type === "") throw new Error("Target tower is not confirmed in the current readback");
      if (action.towerNameConfirmed !== true) throw new Error("Confirm the selected tower name on the current screenshot");
    }
    if (action.intent === "sell_tower" && (action.refundConfirmed !== true || !Number.isFinite(action.refund) || action.refund < 0)) {
      throw new Error("Confirm the visible sale refund before selling a tower");
    }
    if (action.intent === "set_tower_target" && (action.targetModeConfirmed !== true || typeof action.targetMode !== "string" || !action.targetMode.trim())) {
      throw new Error("Confirm the visible targeting mode before changing a tower's target rule");
    }
    if (action.intent === "choose_tower_skill") {
      const choice = state.pendingSkillChoices?.find((item) => item.towerId === String(action.towerId));
      if (!choice || action.choiceNameConfirmed !== true || typeof action.choiceName !== "string") {
        throw new Error("Confirm the pending perk and its visible option name");
      }
      if (choice.options.length > 0 && !choice.options.includes(action.choiceName)) {
        throw new Error("The selected perk is not in the options read from the current screenshot");
      }
    }
    if (action.intent === "activate_round_ability") {
      const ability = state.activeAbilities?.find((item) => item.name === action.abilityName);
      if (!ability || ability.charges == null || ability.charges <= 0 || ability.ready !== true || action.abilityNameConfirmed !== true) {
        throw new Error("Ability name, ready state, and available charge must be confirmed");
      }
      if (typeof action.threatEvidence !== "string" || !action.threatEvidence.trim() || action.threatEvidenceConfirmed !== true) {
        throw new Error("Record the visible threat and why spending this ability now is justified");
      }
    }
    if (action.intent === "ability_target" && (state.activeAbilityTargetMode !== true || action.targetOnPathConfirmed !== true)) {
      throw new Error("Confirm the ability is awaiting a target and the target lies on the enemy path");
    }
    if (action.intent === "open_restart") {
      if (livesLost == null || livesLost < resetAfterLostLives) throw new Error("Opening restart is allowed only after the configured life-loss threshold");
      if (action.restartMenuControlConfirmed !== true) throw new Error("Confirm the visible restart menu control before opening it");
    }
    if (action.intent === "restart") {
      if (livesLost == null || livesLost < resetAfterLostLives) throw new Error("Restart is allowed only after the configured life-loss threshold");
      if (state.currentMenu !== "restart_confirmation" || action.restartControlConfirmed !== true) {
        throw new Error("Confirm the visible restart confirmation before clicking it");
      }
    }

    return { state, observation: latestObservation };
  }

  async function executeOnce(action) {
    const { observation } = checkAction(action);
    const beforeReadback = latestReadback;
    const actionId = randomUUID();
    const startedAt = Date.now();
    const decisionDelayMs = startedAt - observation.capturedAt;
    await journal({
      type: "ACTION_PLANNED",
      actionId,
      intent: action.intent,
      kind: action.kind,
      reason: action.reason,
      expectedChange: action.expectedChange,
      actionDetails: {
        x: action.x ?? null,
        y: action.y ?? null,
        key: action.key ?? null,
        towerId: action.towerId ?? null,
        towerType: action.towerType == null ? null : normalizedName(action.towerType),
        cost: asNumber(action.cost),
        refund: asNumber(action.refund),
        targetMode: action.targetMode ?? null,
        choice: action.choiceName ?? null,
        ability: action.abilityName ?? null,
        threatEvidence: action.threatEvidence ?? null,
      },
      decisionDelayMs,
      observationId: observation.id,
    });

    try {
      if (action.kind === "click") {
        await sky.click({
          window: observation.window,
          screenshotId: observation.screenshotId,
          x: action.x,
          y: action.y,
          mouse_button: "left",
          click_count: 1,
        });
      } else {
        await sky.press_key({ window: observation.window, key: action.key });
      }

      const after = await sky.get_window_state({
        window: observation.window,
        include_screenshot: true,
        include_text: true,
      });
      targetWindow = after.window;
      latestObservation = observationRecord(after);
      latestReadback = null;
      pendingAction = {
        actionId,
        intent: action.intent,
        reason: action.reason,
        expectedChange: action.expectedChange,
        waveBefore: beforeReadback.wave,
        expectedWave: action.intent === "advance_wave" ? beforeReadback.nextWaves?.[0]?.wave ?? null : null,
        startedAt,
        completedAt: Date.now(),
        afterObservationId: latestObservation.id,
        status: "AWAITING_READBACK",
      };

      await journal({
        type: "ACTION_DISPATCHED",
        actionId,
        intent: action.intent,
        decisionDelayMs,
        inputDurationMs: Date.now() - startedAt,
      });
      await journal({
        type: "AFTER_ACTION_OBSERVATION",
        actionId,
        observationId: latestObservation.id,
        screenshotId: latestObservation.screenshotId,
        totalLoopMs: Date.now() - observation.capturedAt,
      });

      return {
        ...after,
        controllerObservationId: latestObservation.id,
        actionId,
        status: "ACTION_SENT_READBACK_REQUIRED",
      };
    } catch (error) {
      pendingAction = {
        actionId,
        intent: action.intent,
        reason: action.reason,
        expectedChange: action.expectedChange,
        startedAt,
        afterObservationId: null,
        status: "OUTCOME_UNKNOWN",
      };
      latestObservation = null;
      latestReadback = null;
      await journal({
        type: "ACTION_OUTCOME_UNKNOWN",
        actionId,
        intent: action.intent,
        error: String(error?.message ?? error),
      });
      throw new Error("Input outcome is unknown. Do not retry; observe the game and resolve this action first.", { cause: error });
    }
  }

  async function confirmAction({ observationId, outcome, summary, errorPrinciple = null } = {}) {
    if (!pendingAction) throw new Error("There is no unresolved action");
    if (!latestObservation || observationId !== latestObservation.id) throw new Error("Confirm against the latest screenshot");
    if (!latestReadback || latestReadback.observationId !== observationId) throw new Error("Record the visual state readback before confirming an action");
    if (!["confirmed", "not_confirmed", "ambiguous"].includes(outcome)) throw new Error("Outcome must be confirmed, not_confirmed, or ambiguous");

    await journal({
      type: outcome === "confirmed" ? "ACTION_VERIFIED" : outcome === "not_confirmed" ? "ACTION_FAILED" : "ACTION_AMBIGUOUS",
      actionId: pendingAction.actionId,
      observationId,
      intent: pendingAction.intent,
      expectedChange: pendingAction.expectedChange,
      outcome,
      summary: String(summary ?? ""),
      errorPrinciple,
      totalLoopMs: Date.now() - latestObservation.capturedAt,
    });

    if (outcome === "confirmed" && pendingAction.intent === "advance_wave") {
      awaitingPostWave = { levelId: latestReadback.levelId, wave: pendingAction.expectedWave };
    }
    if (outcome === "confirmed" && pendingAction.intent === "restart") {
      awaitingPostWave = null;
    }
    if (outcome !== "ambiguous") pendingAction = null;
    return { outcome, pendingAction: pendingAction != null };
  }

  async function addPrinciple({ text, scope, trigger, action, evidence, confidence = null } = {}) {
    if (![text, scope, trigger, action, evidence].every((value) => typeof value === "string" && value.trim())) {
      throw new Error("A principle needs text, scope, trigger, action, and evidence");
    }
    const principleId = randomUUID();
    await journal({
      type: "PRINCIPLE_CANDIDATE",
      principleId,
      text,
      scope,
      trigger,
      action,
      evidence,
      confidence: asNumber(confidence),
      status: "candidate",
    });
    return principleId;
  }

  async function testPrinciple({ principleId, applied, outcome, evidence } = {}) {
    if (!principleId || typeof applied !== "boolean" || !outcome || !evidence) {
      throw new Error("A principle test needs an id, applied flag, outcome, and evidence");
    }
    await journal({
      type: "PRINCIPLE_CASE",
      principleId,
      applied,
      outcome: String(outcome),
      evidence: String(evidence),
      status: applied ? "applied_in_case" : "not_applied",
    });
  }

  async function taskMemory() {
    const events = await readEvents();
    const principles = new Map();
    const cases = new Map();
    for (const event of events) {
      if (event.type === "PRINCIPLE_CANDIDATE") principles.set(event.principleId, { ...event, cases: [] });
      if (event.type === "PRINCIPLE_CASE") cases.set(event.principleId, [...(cases.get(event.principleId) ?? []), event]);
    }
    for (const [id, principle] of principles) principle.cases = cases.get(id) ?? [];
    return {
      sessionId,
      journalPath,
      latestReadback: events.filter((event) => event.type === "STATE_READBACK" && event.sessionId === sessionId).at(-1) ?? null,
      previousSessionReadback: events.filter((event) => event.type === "STATE_READBACK" && event.sessionId !== sessionId).at(-1) ?? null,
      latestWeaponAudit: events.filter((event) => event.type === "WEAPON_POWER_AND_EFFECTIVENESS_SAMPLE").at(-1) ?? null,
      recentWeaponSamples: events.filter((event) => event.type === "WEAPON_POWER_AND_EFFECTIVENESS_SAMPLE").slice(-30),
      recentEffectivenessDeltas: events.filter((event) => event.type === "WEAPON_EFFECTIVENESS_DELTA").slice(-30),
      unresolvedAction: pendingAction,
      awaitingPostWave,
      principles: [...principles.values()],
      recentFailures: events.filter((event) => ["ACTION_FAILED", "ACTION_OUTCOME_UNKNOWN", "ACTION_AMBIGUOUS"].includes(event.type)).slice(-20),
      currentWeaponAudit: latestReadback ? auditWeaponData(latestReadback) : null,
      lag: await lagSummary(),
    };
  }

  async function lagSummary() {
    const events = await readEvents();
    const decisions = events.filter((event) => event.type === "ACTION_PLANNED").map((event) => event.decisionDelayMs).filter(Number.isFinite);
    const roundTrips = events.filter((event) => event.type === "AFTER_ACTION_OBSERVATION").map((event) => event.totalLoopMs).filter(Number.isFinite);
    const inputs = events.filter((event) => event.type === "ACTION_DISPATCHED").map((event) => event.inputDurationMs).filter(Number.isFinite);
    return {
      sampleCount: roundTrips.length,
      decisionDelayMs: { p50: percentile(decisions, 0.5), p95: percentile(decisions, 0.95) },
      inputAndCaptureMs: { p50: percentile(inputs, 0.5), p95: percentile(inputs, 0.95) },
      totalLoopMs: { p50: percentile(roundTrips, 0.5), p95: percentile(roundTrips, 0.95) },
      note: "Measured wall-clock latencies are not game-time lag; compare them with observed wave timing before forecasting.",
    };
  }

  return Object.freeze({
    attach,
    observe,
    recordReadback,
    safetyReport,
    decisionPlan,
    executeOnce,
    confirmAction,
    addPrinciple,
    testPrinciple,
    taskMemory,
    lagSummary,
    loadDamageMatrix,
    matchupAudit,
    comparePowerProfiles,
    compareEffectiveness,
    analyzeSynergyChain,
    calculateEfficiency,
    getJournalPath: () => journalPath,
  });
}

