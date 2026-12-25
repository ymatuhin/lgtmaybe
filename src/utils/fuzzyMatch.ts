function isBoundary(target: string, index: number): boolean {
  if (index === 0) return true;
  const prev = target[index - 1];
  const curr = target[index];
  if (
    prev === "/" ||
    prev === "\\" ||
    prev === "_" ||
    prev === "-" ||
    prev === "." ||
    prev === ":" ||
    prev === " "
  ) {
    return true;
  }
  return prev >= "a" && prev <= "z" && curr >= "A" && curr <= "Z";
}

function scoreSubsequence(
  target: string,
  targetLower: string,
  basenameStart: number,
  token: string,
): number | null {
  let tIdx = 0;
  let score = 0;
  let consecutive = 0;
  let prevMatch = -1;

  for (let qIdx = 0; qIdx < token.length; qIdx++) {
    const ch = token[qIdx];
    const found = targetLower.indexOf(ch, tIdx);
    if (found === -1) return null;

    if (prevMatch !== -1 && found === prevMatch + 1) {
      consecutive += 1;
      score += 14 + Math.min(consecutive * 4, 24);
    } else {
      consecutive = 0;
      if (prevMatch !== -1) {
        score -= Math.min(found - prevMatch - 1, 12);
      }
      score += 4;
    }

    if (isBoundary(target, found)) {
      score += 18;
    }
    if (found >= basenameStart) {
      score += 8;
    }

    prevMatch = found;
    tIdx = found + 1;
  }

  score -= target.length * 0.2;
  return score;
}

function scoreSingleToken(
  target: string,
  targetLower: string,
  basenameStart: number,
  token: string,
): number | null {
  if (!token) return 0;

  const exactIdx = targetLower.indexOf(token);
  if (exactIdx !== -1) {
    let score = 200;
    if (targetLower === token) {
      score += 120;
    }
    if (exactIdx === basenameStart) {
      score += 80;
    } else if (exactIdx > basenameStart) {
      score += 35;
    }
    if (isBoundary(target, exactIdx)) {
      score += 40;
    }
    if (exactIdx === 0) {
      score += 20;
    }
    score -= target.length * 0.25;
    score -= exactIdx * 0.1;
    return score;
  }

  // Ordered subsequence match: prefer basename match when available
  const fullScore = scoreSubsequence(target, targetLower, basenameStart, token);
  if (basenameStart > 0) {
    const base = target.slice(basenameStart);
    const baseScore = scoreSubsequence(base, targetLower.slice(basenameStart), 0, token);
    if (baseScore != null) {
      const boosted = baseScore + 30;
      return fullScore != null ? Math.max(fullScore, boosted) : boosted;
    }
  }
  return fullScore;
}

/**
 * Scores how well `target` matches `query` using whitespace-separated tokens
 * (AND semantics) with contiguous substring and ordered subsequence matching.
 * Returns `null` when any token does not match.
 */
export function fuzzyScore(target: string, query: string): number | null {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;

  const targetLower = target.toLowerCase();
  const basenameStart = target.lastIndexOf("/") + 1;
  let total = 0;

  for (const token of tokens) {
    const tokenScore = scoreSingleToken(target, targetLower, basenameStart, token);
    if (tokenScore == null) return null;
    total += tokenScore;
  }

  return total;
}
