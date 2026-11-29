// How far judges agree on grades 0 to 3: 1 is full agreement, 0 what chance gives.
const GRADES = [0, 1, 2, 3];

/** Krippendorff's alpha for ordinal grades; each unit holds the grades of all judges for one pair. */
export function krippendorffOrdinal(units: readonly (readonly number[])[]) {
  const coincidence = GRADES.map(() => GRADES.map(() => 0));
  for (const grades of units) {
    for (let i = 0; i < grades.length; i++) {
      for (let j = 0; j < grades.length; j++) {
        if (i !== j)
          coincidence[grades[i]][grades[j]] += 1 / (grades.length - 1);
      }
    }
  }
  const marginal = coincidence.map((row) => row.reduce((s, n) => s + n, 0));
  const total = marginal.reduce((s, n) => s + n, 0);
  // Ordinal distance: how many grades lie between c and k, counted by use.
  const distance = (c: number, k: number) => {
    const [low, high] = c < k ? [c, k] : [k, c];
    let between = 0;
    for (let g = low; g <= high; g++) between += marginal[g];
    return (between - (marginal[low] + marginal[high]) / 2) ** 2;
  };
  let observed = 0;
  let expected = 0;
  for (const c of GRADES) {
    for (const k of GRADES) {
      observed += coincidence[c][k] * distance(c, k);
      expected += marginal[c] * marginal[k] * distance(c, k);
    }
  }
  return 1 - ((total - 1) * observed) / expected;
}

/** Cohen's kappa with quadratic weights for two judges' grades of the same pairs. */
export function weightedKappa(a: readonly number[], b: readonly number[]) {
  const weight = (i: number, j: number) => ((i - j) / 3) ** 2;
  const share = (grades: readonly number[], g: number) =>
    grades.filter((x) => x === g).length / grades.length;
  let observed = 0;
  let expected = 0;
  a.forEach((grade, index) => {
    observed += weight(grade, b[index]) / a.length;
  });
  for (const i of GRADES) {
    for (const j of GRADES)
      expected += weight(i, j) * share(a, i) * share(b, j);
  }
  return 1 - observed / expected;
}
