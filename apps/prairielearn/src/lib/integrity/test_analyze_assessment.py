import unittest

from analyze_assessment import analyze, generate_oral_defense_questions


class AnalyzeAssessmentTest(unittest.TestCase):
    def test_starter_codes_subtracted_and_canonical_ordering(self) -> None:
        starter = """
def read_data():
    n = int(input())
    vals = []
    for _ in range(n):
        vals.append(int(input()))
    return vals
"""
        copied_body = """
def solve(items):
    total = 0
    for idx, val in enumerate(items):
        if val % 2 == 0:
            total += val * (idx + 1)
        else:
            total -= val
    return total

print(solve(read_data()))
"""
        res = analyze(
            {
                "threshold": 0.75,
                "questions": [
                    {
                        "question_id": "10",
                        "starter_codes": [starter],
                        "submissions": [
                            {"user_id": "200", "submission_id": "2", "score": 1, "code": starter + copied_body},
                            {
                                "user_id": "50",
                                "submission_id": "1",
                                "score": 1,
                                "code": starter + copied_body.replace("total", "acc").replace("val", "x"),
                            },
                        ],
                    }
                ],
            }
        )
        self.assertEqual(len(res["pairs"]), 1)
        pair = res["pairs"][0]
        # Canonical ordering: user_id_a < user_id_b
        self.assertEqual(pair["user_id_a"], "50")
        self.assertEqual(pair["user_id_b"], "200")
        self.assertGreaterEqual(pair["ast_similarity"], 90.0)

    def test_max_df_filters_common_class_pattern_but_keeps_unique_plagiarism(self) -> None:
        common_header = """
a = int(input())
b = int(input())
c = int(input())
d = a + b + c
if d > 0:
    print(d)
else:
    print(0)
"""
        # 8 students share the common header with distinct unique tails;
        # students 9 and 10 share an identical complex unique tail.
        unique_plag = """
def compute_secret(x, y):
    res = 1
    while x > 0:
        if x % 3 == 1:
            res = (res * y + 7) % 997
        elif x % 3 == 2:
            res = (res + y * 2) % 997
        x //= 3
    return res
print(compute_secret(a, b))
"""
        subs = []
        for idx in range(1, 9):
            tail = f"\nfor k in range({idx}, {idx + 5}):\n    if k % {idx + 1} == 0:\n        d += k * {idx}\nprint(d + {idx})\n"
            subs.append({"user_id": str(idx), "submission_id": str(idx), "score": 1, "code": common_header + tail})

        subs.append({"user_id": "9", "submission_id": "9", "score": 1, "code": common_header + unique_plag})
        subs.append(
            {
                "user_id": "10",
                "submission_id": "10",
                "score": 1,
                "code": common_header + unique_plag.replace("compute_secret", "calc").replace("res", "ans"),
            }
        )

        res = analyze(
            {
                "threshold": 0.75,
                "max_df_ratio": 0.45,
                "min_df_cohort": 6,
                "questions": [{"question_id": "11", "submissions": subs}],
            }
        )
        self.assertGreater(res["stats"]["dropped_common_fps"], 0)
        pair_users = {(p["user_id_a"], p["user_id_b"]) for p in res["pairs"]}
        self.assertIn(("9", "10"), pair_users)

    def test_canary_similarity_preserved_even_with_max_df(self) -> None:
        canary = """
def solve(n):
    s = 0
    for i in range(1, n + 1):
        if i % 2 == 0:
            s += i * i
        else:
            s -= i
    return s
print(solve(int(input())))
"""
        subs = [
            {"user_id": str(i), "submission_id": str(i), "score": 1, "code": canary}
            for i in range(1, 8)
        ]
        res = analyze(
            {
                "threshold": 0.75,
                "max_df_ratio": 0.45,
                "questions": [
                    {"question_id": "12", "ai_canary_codes": [canary], "submissions": subs}
                ],
            }
        )
        self.assertGreaterEqual(res["canary_sims"]["12"]["1"]["ai_canary_similarity"], 95.0)

    def test_oral_defense_questions_generated(self) -> None:
        code = "x = int(input())\nif x > 10:\n    y = x * 2\n    print(y, sep='-')\n"
        qs = generate_oral_defense_questions(code)
        self.assertGreaterEqual(len(qs), 2)
        self.assertLessEqual(len(qs), 4)

    def test_cross_term_archive_matching(self) -> None:
        prev_code = """
def calc_series(limit):
    acc = 0
    for idx in range(1, limit + 1):
        if idx % 3 == 0:
            acc += idx * 2
        elif idx % 2 == 0:
            acc -= idx
        else:
            acc += 1
    return acc
print(calc_series(int(input())))
"""
        run1 = analyze(
            {
                "threshold": 0.75,
                "questions": [
                    {
                        "question_id": "20",
                        "submissions": [
                            {"user_id": "1", "submission_id": "101", "score": 1, "code": prev_code}
                        ],
                    }
                ],
            }
        )
        archived_fps = run1["submission_fps"]["20"]["1"]
        self.assertGreaterEqual(len(archived_fps), 3)

        run2 = analyze(
            {
                "threshold": 0.75,
                "questions": [
                    {
                        "question_id": "20",
                        "archived_submissions": [
                            {
                                "course_instance_name": "Fall-1404",
                                "assessment_tid": "hw1",
                                "uid": "prev_student@iust.ac.ir",
                                "fp_hashes": archived_fps,
                            }
                        ],
                        "submissions": [
                            {
                                "user_id": "2",
                                "submission_id": "202",
                                "score": 1,
                                "code": prev_code.replace("calc_series", "compute").replace("acc", "total"),
                            }
                        ],
                    }
                ],
            }
        )
        match = run2["cross_term_matches"]["20"].get("2")
        self.assertIsNotNone(match)
        self.assertEqual(match["course_instance_name"], "Fall-1404")
        self.assertGreaterEqual(match["similarity"], 90.0)


if __name__ == "__main__":
    unittest.main()
