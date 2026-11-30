"""Bound fixed-divisor scores for the published graph and keyword comparison."""
import json
import math
import subprocess
from collections import defaultdict

# The cross-disease table and the exact judgment pool used to score it.
REVISION = "b43891f"
GROUPS = {
    "Prostate cancer": "patient-",
    "Breast cancer": "Breast-",
    "Lung cancer": "Lung-",
    "Rheumatoid arthritis": "Arthritis-",
    "Crohn disease": "Crohn-",
}


def snapshot(path):
    return subprocess.check_output(["git", "show", f"{REVISION}:{path}"], text=True)


def dcg(grades):
    return sum((2**grade - 1) / math.log2(rank + 2)
               for rank, grade in enumerate(grades))


def factors_by_point():
    points = defaultdict(dict)
    for name in ("graph-llm-judgments", "keyword-llm-judgments", "disease-judgments"):
        data = json.loads(snapshot(f"matcher/evaluation/{name}.json"))
        for point, entry in data["points"].items():
            for grade, ids in entry["grades"].items():
                for source in ids.split():
                    points[point].setdefault(source, int(grade))
    maximum = dcg([3] * 10)
    return {point: dcg(sorted(grades.values(), reverse=True)[:10]) / maximum
            for point, grades in points.items()}


def extreme(mean, factors):
    # Each original point score is in [0, 1]. Allocate the known total
    # to the smallest factors first for the minimum, largest for the maximum.
    total = min(len(factors), max(0, mean * len(factors)))
    return sum(weight * min(1, max(0, total - i))
               for i, weight in enumerate(factors)) / len(factors)


def main():
    factors = factors_by_point()
    table = snapshot("research/graph-based-matching.md")
    bounds = {}
    for line in table.splitlines():
        cells = [cell.strip() for cell in line.strip("|").split("|")]
        if cells[0] not in GROUPS or cells[1] not in ("Graph", "Keyword"):
            continue
        disease, method = cells[:2]
        weights = sorted(w for point, w in factors.items() if point.startswith(GROUPS[disease]))
        scores = cells[5].split(" / ")
        assert len(weights) == (129 if disease == "Prostate cancer" else 3)
        assert len(scores) == 2
        for form, score in zip(("graph input", "timeline"), scores):
            mean = float(score)
            # Published means are rounded to three decimal places.
            bounds[disease, form, method] = (
                extreme(mean - 0.0005, weights),
                extreme(mean + 0.0005, weights[::-1]),
            )
    for disease in GROUPS:
        for form in ("graph input", "timeline"):
            gmin, gmax = bounds[disease, form, "Graph"]
            kmin, kmax = bounds[disease, form, "Keyword"]
            # Round outwards to keep the printed differences conservative.
            low = math.floor((gmin - kmax) * 1000) / 1000
            high = math.ceil((gmax - kmin) * 1000) / 1000
            print(f"{disease:22} {form:12} {low:+.3f} to {high:+.3f}")


if __name__ == "__main__":
    main()
