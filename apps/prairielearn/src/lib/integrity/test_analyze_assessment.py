import unittest

from analyze_assessment import (
    ALGO_VERSION,
    analyze,
    compute_reference_diff,
    generate_oral_defense_questions,
)


class AnalyzeAssessmentTest(unittest.TestCase):
    def test_local_alpha_renaming_resists_dummy_var_and_renames(self) -> None:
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
        # Inserting a dummy variable before everything used to shift V0..Vn globally and break matching.
        shifted_copy = (
            "dummy_shift = 0\n"
            "print(dummy_shift)\n"
            + starter
            + copied_body.replace("total", "acc").replace("val", "x").replace("idx", "pos")
        )
        res = analyze(
            {
                "threshold": 0.75,
                "questions": [
                    {
                        "question_id": "10",
                        "starter_codes": [starter],
                        "submissions": [
                            {"user_id": "200", "submission_id": "2", "score": 1, "code": starter + copied_body},
                            {"user_id": "50", "submission_id": "1", "score": 1, "code": shifted_copy},
                        ],
                    }
                ],
            }
        )
        self.assertEqual(res["algo_version"], ALGO_VERSION)
        self.assertEqual(len(res["pairs"]), 1)
        pair = res["pairs"][0]
        self.assertEqual(pair["user_id_a"], "50")
        self.assertEqual(pair["user_id_b"], "200")
        self.assertGreaterEqual(pair["containment"], 85.0)
        self.assertGreaterEqual(pair["shared_fp_count"], 4)

    def test_starter_full_kgrams_subtracted_without_boundary_leak(self) -> None:
        starter = """
def read_matrix(rows, cols):
    mat = []
    for r in range(rows):
        row = []
        for c in range(cols):
            row.append(int(input()))
        mat.append(row)
    return mat
"""
        sub_a = starter + "\nprint(sum(read_matrix(2, 2)[0]))\n"
        sub_b = starter + "\nfor x in read_matrix(3, 3):\n    print(max(x))\n"
        res = analyze(
            {
                "threshold": 0.75,
                "questions": [
                    {
                        "question_id": "10b",
                        "starter_codes": [starter],
                        "submissions": [
                            {"user_id": "1", "submission_id": "1", "score": 1, "code": sub_a},
                            {"user_id": "2", "submission_id": "2", "score": 1, "code": sub_b},
                        ],
                    }
                ],
            }
        )
        self.assertEqual(len(res["pairs"]), 0)

    def test_containment_guard_blocks_short_stub_false_positive(self) -> None:
        stub = """
n = int(input())
s = 0
for i in range(n):
    s += i
print(s)
"""
        long_code = (
            stub
            + """
def extra_work(a, b, c):
    res = []
    for k in range(a, b):
        if k % c == 0:
            res.append(k * k + 3)
        elif k % 2 == 0:
            res.append(k - 1)
        else:
            res.append(k + 5)
    total = 0
    for item in res:
        if item > 10:
            total += item // 2
        else:
            total -= item * 3
    return total

print(extra_work(1, 20, 3))
"""
        )
        res = analyze(
            {
                "threshold": 0.75,
                "questions": [
                    {
                        "question_id": "10c",
                        "submissions": [
                            {"user_id": "1", "submission_id": "1", "score": 1, "code": stub},
                            {"user_id": "2", "submission_id": "2", "score": 1, "code": long_code},
                        ],
                    }
                ],
            }
        )
        self.assertEqual(len(res["pairs"]), 0)

    def test_excluded_pairs_suppressed_and_excluded_from_union_find(self) -> None:
        code = """
def calc(n):
    acc = 1
    for i in range(1, n + 1):
        if i % 3 == 0:
            acc = (acc * i + 5) % 1000
        else:
            acc = (acc + i * 2) % 1000
    return acc
print(calc(int(input())))
"""
        # Pair (1, 2) is whitelisted/excluded; (2, 3) is active -> (1, 2) must have cluster_id=None
        res = analyze(
            {
                "threshold": 0.75,
                "questions": [
                    {
                        "question_id": "10d",
                        "excluded_pairs": ["1:2"],
                        "submissions": [
                            {"user_id": "1", "submission_id": "1", "score": 1, "code": code},
                            {"user_id": "2", "submission_id": "2", "score": 1, "code": code},
                            {"user_id": "3", "submission_id": "3", "score": 1, "code": code},
                        ],
                    }
                ],
            }
        )
        pair_12 = next(p for p in res["pairs"] if p["user_id_a"] == "1" and p["user_id_b"] == "2")
        self.assertTrue(pair_12["is_suppressed"])
        self.assertIsNone(pair_12["cluster_id"])
        self.assertGreaterEqual(res["stats"]["suppressed_pairs"], 1)

    def test_max_df_and_mass_convergence_alert(self) -> None:
        leaked = """
def compute_secret(x, y):
    res = 1
    while x > 0:
        if x % 3 == 1:
            res = (res * y + 7) % 997
        elif x % 3 == 2:
            res = (res + y * 2) % 997
        else:
            res = (res * 3 + 1) % 997
        x //= 3
    return res
a = int(input())
b = int(input())
print(compute_secret(a, b))
"""
        subs = [
            {"user_id": str(i), "submission_id": str(i), "score": 1, "code": leaked}
            for i in range(1, 8)
        ]
        res = analyze(
            {
                "threshold": 0.75,
                "max_df_ratio": 0.45,
                "min_df_cohort": 6,
                "questions": [{"question_id": "11", "submissions": subs}],
            }
        )
        self.assertGreater(res["stats"]["dropped_common_fps"], 0)
        self.assertEqual(len(res["mass_convergence_alerts"]), 1)
        self.assertEqual(res["mass_convergence_alerts"][0]["question_id"], "11")
        self.assertGreaterEqual(res["mass_convergence_alerts"][0]["converged_pct"], 80)

    def test_obfuscation_dead_code_and_reordered_functions(self) -> None:
        orig = """
def helper_a(x):
    total = 0
    for i in range(x):
        if i % 2 == 0:
            total += i * 3
        else:
            total -= i
    return total

def helper_b(y):
    res = 1
    while y > 1:
        res *= y
        y -= 1
    return res

n = int(input())
print(helper_a(n) + helper_b(n))
"""
        obfuscated = """
unused_decoy = 999
if False:
    print("dead branch")

def func_second(m):
    ans = 1
    pass
    while m > 1:
        ans *= m
        m -= 1
    return ans
    ans = 0

def func_first(k):
    if True:
        s = 0
        for j in range(k):
            if j % 2 == 0:
                s += j * 3
            else:
                s -= j
        return s

v = int(input())
print(func_first(v) + func_second(v))
"""
        res = analyze(
            {
                "threshold": 0.75,
                "questions": [
                    {
                        "question_id": "12",
                        "submissions": [
                            {"user_id": "1", "submission_id": "1", "score": 1, "code": orig},
                            {"user_id": "2", "submission_id": "2", "score": 1, "code": obfuscated},
                        ],
                    }
                ],
            }
        )
        self.assertEqual(len(res["pairs"]), 1)
        self.assertGreaterEqual(res["pairs"][0]["ast_similarity"], 85.0)

    def test_multifile_ast_detects_copied_helper(self) -> None:
        helper_code = """
def secret_algo(vals):
    acc = 0
    for idx, v in enumerate(vals):
        if v % 3 == 0:
            acc += v * (idx + 2)
        elif v % 2 == 0:
            acc -= v
        else:
            acc += 7
    return acc
"""
        res = analyze(
            {
                "threshold": 0.75,
                "questions": [
                    {
                        "question_id": "13",
                        "submissions": [
                            {
                                "user_id": "1",
                                "submission_id": "1",
                                "score": 1,
                                "files": [
                                    {"name": "vscode_solution.py", "code": "import helper\nprint(helper.secret_algo([1,2,3]))\n"},
                                    {"name": "helper.py", "code": helper_code},
                                ],
                            },
                            {
                                "user_id": "2",
                                "submission_id": "2",
                                "score": 1,
                                "files": [
                                    {"name": "vscode_solution.py", "code": "import utils\nprint(utils.secret_algo([4,5,6]))\n"},
                                    {"name": "utils.py", "code": helper_code.replace("acc", "total")},
                                ],
                            },
                        ],
                    }
                ],
            }
        )
        self.assertEqual(len(res["pairs"]), 1)
        by_file = res["pairs"][0]["matched_lines"]["by_file"]
        self.assertIn("helper.py", by_file["a"])
        self.assertIn("utils.py", by_file["b"])

    def test_cross_term_self_match_separated(self) -> None:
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
                            {"user_id": "77", "uid": "retaker@iust.ac.ir", "submission_id": "101", "score": 1, "code": prev_code}
                        ],
                    }
                ],
            }
        )
        archived_entry = run1["submission_fps"]["20"]["77"]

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
                                "user_id": "77",
                                "uid": "retaker@iust.ac.ir",
                                "fp_hashes": archived_entry["hashes"],
                                "fp_count": archived_entry["fp_count"],
                            }
                        ],
                        "submissions": [
                            {
                                "user_id": "77",
                                "uid": "retaker@iust.ac.ir",
                                "submission_id": "202",
                                "score": 1,
                                "code": prev_code,
                            }
                        ],
                    }
                ],
            }
        )
        match = run2["cross_term_matches"]["20"].get("77")
        self.assertIsNotNone(match)
        self.assertTrue(match["is_self_match"])

    def test_starter_type_hints_and_docstring_not_flagged_as_ai(self) -> None:
        # Mirrors courses/iust-bp/questions/python/is-prime/tests/initial_code.py
        starter = '''def is_prime(n: int) -> bool:
    """
    تابع تشخیص عدد اول
    ورودی:
        n (int): عدد صحیح ورودی
    """
    # کد خود را اینجا بنویسید
    pass
'''
        honest_student = '''def is_prime(n: int) -> bool:
    """
    تابع تشخیص عدد اول
    ورودی:
        n (int): عدد صحیح ورودی
    """
    if n < 2:
        return False
    for d in range(2, n):
        if n % d == 0:
            return False
    return True
'''
        res = analyze(
            {
                "module_number": 1,
                "questions": [
                    {
                        "question_id": "30",
                        "starter_codes": [starter],
                        "submissions": [
                            {"user_id": "1", "submission_id": "1", "score": 1, "code": honest_student}
                        ],
                    }
                ],
            }
        )
        self.assertEqual(res["ai_signals"]["30"]["1"], [])

    def test_ai_signals_persian_comments_unicode_and_sys_exit_not_stdin(self) -> None:
        code = '''import sys
# گام ۱: دریافت ورودی از کاربر — نسخه اول
# گام ۲: محاسبه نتیجه نهایی — بخش اصلی
# گام ۳: چاپ خروجی برنامه
msg = "# Read input and Calculate result"
if len(msg) == 0:
    sys.exit(0)
x = [i * 2 for i in range(5)]
print(x)
'''
        res = analyze(
            {
                "module_number": 1,
                "allowed_constructs": ["comprehension"],
                "questions": [
                    {
                        "question_id": "31",
                        "submissions": [{"user_id": "1", "submission_id": "1", "score": 1, "code": code}],
                    }
                ],
            }
        )
        codes = {s["code"] for s in res["ai_signals"]["31"]["1"]}
        self.assertIn("persian_llm_comments", codes)
        self.assertIn("llm_unicode_tells", codes)
        self.assertNotIn("sys_stdin", codes)
        self.assertNotIn("comprehension_early", codes)
        self.assertNotIn("english_llm_comments", codes)

    def test_stylometry_lowercase_word_and_pep8_spacing(self) -> None:
        messy_code = "total=0\ncount=1\narea=2\nscore=3\nprint(total+count+area+score)\n"
        clean_code = "total = 0\ncount = 1\narea = 2\nscore = 3\nprint(total + count + area + score)\n"
        res = analyze(
            {
                "questions": [
                    {
                        "question_id": "32",
                        "submissions": [
                            {"user_id": "1", "submission_id": "1", "score": 1, "code": messy_code},
                            {"user_id": "2", "submission_id": "2", "score": 1, "code": clean_code},
                        ],
                    }
                ]
            }
        )
        st1 = res["stylometry"]["32"]["1"]
        st2 = res["stylometry"]["32"]["2"]
        self.assertEqual(st1["naming_style"], "lowercase_word")
        self.assertLess(st1["pep8_spacing_ratio"], 0.2)
        self.assertGreaterEqual(st2["pep8_spacing_ratio"], 0.95)

    def test_ref_diff_highlights_lines_and_shared_identifiers(self) -> None:
        code = """
def calculate_discounted_price(unit_price, quantity):
    gross_amount = unit_price * quantity
    if quantity >= 10:
        final_amount = gross_amount * 0.85
    else:
        final_amount = gross_amount
    return final_amount
print(calculate_discounted_price(100, 12))
"""
        out = compute_reference_diff(
            {
                "files": [{"name": "vscode_solution.py", "code": code}],
                "references": [{"file_name": "ai_canaries/chatgpt.py", "code": code}],
            }
        )
        ref = out["references"][0]
        self.assertGreaterEqual(ref["ast_similarity"], 95.0)
        self.assertGreaterEqual(ref["identifier_jaccard"], 95.0)
        self.assertGreater(len(ref["matched_lines"]["student"]), 0)
        self.assertGreater(len(ref["matched_lines"]["reference"]), 0)

    def test_oral_defense_prioritizes_advanced_constructs(self) -> None:
        code = "nums = [int(x) for x in input().split()]\ntry:\n    print(nums[::-1])\nexcept ValueError:\n    print(0)\n"
        qs = generate_oral_defense_questions(code)
        self.assertGreaterEqual(len(qs), 2)
        self.assertTrue(any("Comprehension" in q["question"] for q in qs))
        self.assertTrue(all(q.get("expected_answer") for q in qs))

    def test_oral_defense_multifile_recursion_stdlib_sort_and_smart_fallback(self) -> None:
        file_a = "# comment header\nimport math\nfrom collections import Counter\n\ndef fact(n):\n    if n <= 1:\n        return 1\n    return n * fact(n - 1)\n"
        file_b = "pairs = [('b', 2), ('a', 1)]\npairs.sort(key=lambda p: p[1])\nfreq = {'a': 1}\nfor idx, val in enumerate(pairs):\n    print(idx, val)\n"
        qs = generate_oral_defense_questions(
            "",
            files=[{"name": "helpers.py", "code": file_a}, {"name": "main.py", "code": file_b}],
        )
        self.assertGreaterEqual(len(qs), 4)
        self.assertLessEqual(len(qs), 5)
        file_names = {q.get("file_name") for q in qs}
        self.assertIn("helpers.py", file_names)
        self.assertIn("main.py", file_names)
        self.assertTrue(all(q.get("expected_answer") for q in qs))

        # Smart fallback skips import/comment line 1
        simple = "# just a comment\nimport sys\nx = 42\nprint(x)\n"
        qs_simple = generate_oral_defense_questions(simple)
        self.assertTrue(any(q["line"] >= 3 for q in qs_simple))

    def test_disallowed_loops_and_question_construct_overrides(self) -> None:
        loop_code = "total = 0\nfor i in range(5):\n    total += i\nwhile total > 0:\n    total -= 1\n"
        res = analyze(
            {
                "module_number": 1,
                "disallowed_constructs": ["for_loop", "while_loop"],
                "question_construct_overrides": {
                    "51": {"allowed": ["for_loop"], "disallowed": ["import_stmt"]},
                },
                "questions": [
                    {
                        "question_id": "50",
                        "submissions": [{"user_id": "1", "submission_id": "1", "score": 1, "code": loop_code}],
                    },
                    {
                        "question_id": "51",
                        "submissions": [
                            {"user_id": "1", "submission_id": "2", "score": 1, "code": "import math\n" + loop_code}
                        ],
                    },
                ],
            }
        )
        q50_codes = {s["code"] for s in res["ai_signals"]["50"]["1"]}
        self.assertIn("for_loop", q50_codes)
        self.assertIn("while_loop", q50_codes)

        q51_codes = {s["code"] for s in res["ai_signals"]["51"]["1"]}
        self.assertNotIn("for_loop", q51_codes)
        self.assertIn("while_loop", q51_codes)
        self.assertIn("import_stmt", q51_codes)

    def test_pair_rename_bijection_and_shared_fossils(self) -> None:
        source_code = """
x = input().replace(" ", "")
a = ""
b = ""
op = ""
plus = x.find("+")
minus = x.find("-", 1)
multiply = x.find("*")
divide = x.find("/")
if minus > 0 and x[minus - 1] in "+*/":
    minus = x.find("-", minus + 1)
operator_count = (plus != -1) + (minus != -1) + (multiply != -1) + (divide != -1)
if operator_count == 1:
    op_place = max(plus, minus, multiply, divide)
    a = x[:op_place]
    op = x[op_place]
    b = x[op_place + 1:]
    valid = x != "" and len(x) > 2 and operator_count == 1
    ab_ok = a.removeprefix("-").isdigit() and b.removeprefix("-").isdigit()
    if valid and ab_ok:
        print(int(a) + int(b))
    else:
        print("INVALID")
"""
        copier_code = """
e = input().replace(" ", "")
a = ""
b = ""
op = ""
p = e.find("+")
m = e.find("-", 1)
z = e.find("*")
t = e.find("/")
if m > 0 and e[m - 1] in "+*/":
    m = e.find("-", m + 1)
operator_count = (p != -1) + (m != -1) + (z != -1) + (t != -1)
if operator_count == 1:
    d = max(p, m, z, t)
    a = e[:d]
    op = e[d]
    b = e[d + 1:]
    valid = e != "" and len(e) > 2 and operator_count == 1
    ab_ok = a.removeprefix("-").isdigit() and b.removeprefix("-").isdigit()
    if valid and ab_ok:
        print(int(a) + int(b))
    else:
        print("INVALID")
"""
        res = analyze(
            {
                "questions": [
                    {
                        "question_id": "99",
                        "submissions": [
                            {"user_id": "1", "submission_id": "10", "score": 1, "code": source_code},
                            {"user_id": "2", "submission_id": "20", "score": 1, "code": copier_code},
                        ],
                    }
                ]
            }
        )
        self.assertGreaterEqual(len(res["pairs"]), 1)
        pair = res["pairs"][0]
        rev = pair["matched_lines"].get("rename_evidence")
        self.assertIsNotNone(rev)
        assert rev is not None
        self.assertGreaterEqual(rev["bijection_consistency"], 0.9)
        self.assertGreaterEqual(rev["renamed_var_count"], 5)
        self.assertIn("operator_count", rev["preserved_rare_vars"])
        self.assertGreaterEqual(rev["shared_fossil_count"], 3)


if __name__ == "__main__":
    unittest.main()
