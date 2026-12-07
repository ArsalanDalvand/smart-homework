#!/usr/bin/env python3
"""AST-based structural plagiarism (Winnowing), AI footprint, stylometry, strategy clustering,
and personalized oral defense question generator for Python submissions.
"""

from __future__ import annotations

import ast
import hashlib
import io
import json
import math
import re
import sys
import tokenize
from collections import Counter, defaultdict
from typing import Any

BUILTINS_KEEP = frozenset(
    {
        "input",
        "print",
        "int",
        "float",
        "str",
        "bool",
        "list",
        "dict",
        "set",
        "tuple",
        "len",
        "range",
        "abs",
        "min",
        "max",
        "sum",
        "round",
        "sorted",
        "enumerate",
        "zip",
        "map",
        "filter",
        "type",
        "isinstance",
        "ord",
        "chr",
        "pow",
        "divmod",
    }
)

EARLY_MODULES = frozenset({"S0", "S1", "S2", "C0", "C1"})

ENGLISH_LLM_COMMENT_RE = re.compile(
    r"#\s*(Read|Get|Input|Calculate|Compute|Check|Print|Output|Display|Convert|Initialize|Define|Handle|Validate|Return)\b",
    re.IGNORECASE,
)


def _ast_tokens(code: str) -> list[tuple[str, int]]:
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return _fallback_tokens(code)

    tokens: list[tuple[str, int]] = []
    var_map: dict[str, str] = {}

    def norm_name(name: str) -> str:
        if name in BUILTINS_KEEP:
            return f"BI:{name}"
        if name not in var_map:
            var_map[name] = f"V{len(var_map)}"
        return var_map[name]

    def visit(node: ast.AST) -> None:
        lineno = getattr(node, "lineno", 0)
        if (
            isinstance(node, ast.Expr)
            and isinstance(node.value, ast.Constant)
            and isinstance(node.value.value, str)
        ):
            return

        if isinstance(node, ast.Name):
            tokens.append((norm_name(node.id), lineno))
            return
        if isinstance(node, ast.arg):
            tokens.append((norm_name(node.arg), lineno))
            return
        if isinstance(node, ast.Constant):
            if isinstance(node.value, bool):
                tokens.append(("BOOL", lineno))
            elif isinstance(node.value, (int, float, complex)):
                tokens.append(("NUM", lineno))
            elif isinstance(node.value, str):
                tokens.append(("STR", lineno))
            else:
                tokens.append(("CONST", lineno))
            return
        if isinstance(node, ast.FunctionDef):
            tokens.append(("FUNCDEF", lineno))
            for child in ast.iter_child_nodes(node):
                visit(child)
            return
        if isinstance(node, ast.Attribute):
            visit(node.value)
            tokens.append((f"ATTR:{node.attr}", lineno))
            return

        if not isinstance(node, (ast.Module, ast.Load, ast.Store, ast.Del, ast.arguments)):
            tokens.append((type(node).__name__, lineno))

        for child in ast.iter_child_nodes(node):
            visit(child)

    visit(tree)
    return tokens


def _fallback_tokens(code: str) -> list[tuple[str, int]]:
    tokens: list[tuple[str, int]] = []
    try:
        reader = io.StringIO(code).readline
        for tok in tokenize.generate_tokens(reader):
            if tok.type in (
                tokenize.COMMENT,
                tokenize.NL,
                tokenize.NEWLINE,
                tokenize.INDENT,
                tokenize.DEDENT,
                tokenize.ENDMARKER,
                tokenize.ENCODING,
            ):
                continue
            if tok.type == tokenize.NAME:
                tokens.append((f"BI:{tok.string}" if tok.string in BUILTINS_KEEP else "VAR", tok.start[0]))
            elif tok.type == tokenize.NUMBER:
                tokens.append(("NUM", tok.start[0]))
            elif tok.type == tokenize.STRING:
                tokens.append(("STR", tok.start[0]))
            else:
                tokens.append((tok.string, tok.start[0]))
    except tokenize.TokenError:
        pass
    return tokens


def _winnow(tokens: list[tuple[str, int]], k: int = 5, window: int = 4) -> dict[str, set[int]]:
    n = len(tokens)
    if n < k:
        if n == 0:
            return {}
        sig = "|".join(t for t, _ in tokens)
        h = hashlib.blake2b(sig.encode("utf-8"), digest_size=8).hexdigest()
        return {h: {ln for _, ln in tokens if ln > 0}}

    kgrams: list[tuple[str, set[int]]] = []
    for i in range(n - k + 1):
        chunk = tokens[i : i + k]
        sig = "|".join(t for t, _ in chunk)
        h = hashlib.blake2b(sig.encode("utf-8"), digest_size=8).hexdigest()
        lines = {ln for _, ln in chunk if ln > 0}
        kgrams.append((h, lines))

    fingerprints: dict[str, set[int]] = defaultdict(set)
    if len(kgrams) <= window:
        for h, lines in kgrams:
            fingerprints[h].update(lines)
        return dict(fingerprints)

    for i in range(len(kgrams) - window + 1):
        win = kgrams[i : i + window]
        min_idx = 0
        for j in range(1, window):
            if win[j][0] <= win[min_idx][0]:
                min_idx = j
        h, lines = win[min_idx]
        fingerprints[h].update(lines)

    return dict(fingerprints)


def _fp_similarity(keys_a: set[str], keys_b: set[str]) -> tuple[float, float]:
    if not keys_a or not keys_b:
        return 0.0, 0.0
    inter = keys_a & keys_b
    if not inter:
        return 0.0, 0.0
    jaccard = len(inter) / len(keys_a | keys_b)
    containment = len(inter) / min(len(keys_a), len(keys_b))
    return jaccard, containment


def _weighted_fp_similarity(
    keys_a: set[str],
    keys_b: set[str],
    weights: dict[str, float],
) -> tuple[float, float]:
    if not keys_a or not keys_b:
        return 0.0, 0.0
    inter = keys_a & keys_b
    if not inter:
        return 0.0, 0.0
    w_inter = sum(weights.get(h, 1.0) for h in inter)
    w_a = sum(weights.get(h, 1.0) for h in keys_a)
    w_b = sum(weights.get(h, 1.0) for h in keys_b)
    w_union = w_a + w_b - w_inter
    min_w = min(w_a, w_b)
    if w_union <= 0 or min_w <= 0:
        return 0.0, 0.0
    return w_inter / w_union, w_inter / min_w


def _extract_stylometry(code: str) -> dict[str, Any]:
    comment_lines = sum(1 for ln in code.splitlines() if ln.strip().startswith("#"))
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return {
            "avg_var_len": 0.0,
            "naming_style": "unknown",
            "comment_lines": comment_lines,
            "ast_node_count": 0,
        }

    var_names: set[str] = set()
    node_count = 0
    for node in ast.walk(tree):
        node_count += 1
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            if node.id not in BUILTINS_KEEP:
                var_names.add(node.id)
        elif isinstance(node, ast.arg):
            var_names.add(node.arg)

    if not var_names:
        return {
            "avg_var_len": 0.0,
            "naming_style": "none",
            "comment_lines": comment_lines,
            "ast_node_count": node_count,
        }

    avg_len = round(sum(len(v) for v in var_names) / len(var_names), 1)
    single_cnt = sum(1 for v in var_names if len(v) <= 2)
    snake_cnt = sum(1 for v in var_names if "_" in v and v.islower())
    camel_cnt = sum(1 for v in var_names if any(c.isupper() for c in v) and "_" not in v)

    if single_cnt >= len(var_names) * 0.6:
        style = "single_char"
    elif snake_cnt > camel_cnt and snake_cnt > 0:
        style = "snake_case"
    elif camel_cnt > snake_cnt and camel_cnt > 0:
        style = "camelCase"
    else:
        style = "mixed"

    return {
        "avg_var_len": avg_len,
        "naming_style": style,
        "comment_lines": comment_lines,
        "ast_node_count": node_count,
    }


def _classify_strategy(code: str) -> str:
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return "نامشخص (خطای نحوی)"

    has_def = False
    has_loop = False
    has_if = False
    has_tuple_cmp = False
    has_bool_op = False

    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            has_def = True
        elif isinstance(node, (ast.For, ast.While)):
            has_loop = True
        elif isinstance(node, ast.If):
            has_if = True
        elif isinstance(node, ast.BoolOp):
            has_bool_op = True
        elif isinstance(node, ast.Compare) and isinstance(node.left, ast.Tuple):
            has_tuple_cmp = True

    if has_def:
        return "تابع‌محور (def)"
    if has_loop:
        return "حلقه‌محور (for/while)"
    if has_tuple_cmp:
        return "مقایسه تاپل (Tuple Comparison)"
    if has_if:
        return "شرطی (if / elif / else)"
    if has_bool_op:
        return "عملگرهای منطقی بدون if"
    return "محاسباتی / خطی مستقیم"


def _detect_ai_signals(code: str, module_name: str) -> list[dict[str, str]]:
    signals: list[dict[str, str]] = []
    is_early = module_name.upper() in EARLY_MODULES

    try:
        tree = ast.parse(code)
    except SyntaxError:
        return signals

    has_type_hints = False
    has_main_guard = False
    has_comp = False
    has_lambda = False
    has_sys_stdin = False
    has_try_except = False
    has_docstring = False

    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if node.returns is not None or any(a.annotation is not None for a in node.args.args):
                has_type_hints = True
            if (
                node.body
                and isinstance(node.body[0], ast.Expr)
                and isinstance(node.body[0].value, ast.Constant)
                and isinstance(node.body[0].value.value, str)
                and len(node.body[0].value.value) >= 20
            ):
                has_docstring = True
        elif isinstance(node, ast.AnnAssign):
            has_type_hints = True
        elif isinstance(node, ast.If):
            if (
                isinstance(node.test, ast.Compare)
                and isinstance(node.test.left, ast.Name)
                and node.test.left.id == "__name__"
            ):
                has_main_guard = True
        elif isinstance(node, (ast.ListComp, ast.DictComp, ast.SetComp, ast.GeneratorExp)):
            has_comp = True
        elif isinstance(node, ast.Lambda):
            has_lambda = True
        elif isinstance(node, ast.Import):
            if any(alias.name == "sys" for alias in node.names):
                has_sys_stdin = True
        elif isinstance(node, ast.ImportFrom) and node.module == "sys":
            has_sys_stdin = True
        elif isinstance(node, ast.Try):
            has_try_except = True

    if has_type_hints:
        signals.append({"code": "type_hints", "label": "استفاده از Type Hints (تدریس‌نشده)"})
    if has_main_guard:
        signals.append({"code": "main_guard", "label": "الگوی if __name__ == '__main__'"})
    if has_docstring:
        signals.append({"code": "docstring", "label": "داک‌استرینگ رسمی در کد مقدماتی"})
    if is_early and has_comp:
        signals.append({"code": "comprehension_early", "label": "استفاده از Comprehension در هفته‌های اول"})
    if is_early and has_lambda:
        signals.append({"code": "lambda_early", "label": "استفاده از lambda در هفته‌های اول"})
    if is_early and has_sys_stdin:
        signals.append({"code": "sys_stdin", "label": "استفاده از sys.stdin در هفته‌های اول"})
    if is_early and has_try_except:
        signals.append({"code": "try_except_early", "label": "استفاده از try/except در هفته‌های اول"})

    en_comments = ENGLISH_LLM_COMMENT_RE.findall(code)
    if len(en_comments) >= 3:
        signals.append(
            {"code": "english_llm_comments", "label": f"کامنت‌های ساختاریافته انگلیسی ({len(en_comments)} مورد)"}
        )

    return signals


def generate_oral_defense_questions(code: str) -> list[dict[str, Any]]:
    """Generate 3-4 personalized Persian oral defense questions directly from the student's AST."""
    questions: list[dict[str, Any]] = []
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return [
            {
                "line": 1,
                "question": "این کد خطای نحوی (SyntaxError) دارد؛ توضیح بده کدام خط مشکل دارد و چطور آن را اصلاح می‌کنی؟",
            }
        ]

    lines = code.splitlines()

    def snippet(lineno: int) -> str:
        if 1 <= lineno <= len(lines):
            return lines[lineno - 1].strip()
        return ""

    for node in ast.walk(tree):
        if len(questions) >= 4:
            break
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id == "print" and any(kw.arg == "sep" for kw in node.keywords):
                questions.append(
                    {
                        "line": node.lineno,
                        "snippet": snippet(node.lineno),
                        "question": f"در خط {node.lineno} چرا از پارامتر sep در print استفاده کردی؟ اگر sep را حذف کنی خروجی دقیقاً چه فرقی می‌کند؟",
                    }
                )
            elif node.func.id in ("float", "int") and node.args and isinstance(node.args[0], ast.Call):
                if isinstance(node.args[0].func, ast.Name) and node.args[0].func.id == "input":
                    other = "int" if node.func.id == "float" else "float"
                    questions.append(
                        {
                            "line": node.lineno,
                            "snippet": snippet(node.lineno),
                            "question": f"در خط {node.lineno} چرا ورودی را به {node.func.id} تبدیل کردی؟ اگر به جای آن {other} می‌گذاشتی روی چه ورودی‌هایی خطا یا خروجی اشتباه می‌داد؟",
                        }
                    )
        elif isinstance(node, ast.If):
            questions.append(
                {
                    "line": node.lineno,
                    "snippet": snippet(node.lineno),
                    "question": f"شرط خط {node.lineno} چه زمانی True و چه زمانی False می‌شود؟ یک ورودی مثال بزن که وارد شاخه مقابل (elif/else) شود.",
                }
            )
        elif isinstance(node, ast.Assign) and isinstance(node.value, ast.BinOp):
            if node.targets and isinstance(node.targets[0], ast.Name):
                var_name = node.targets[0].id
                questions.append(
                    {
                        "line": node.lineno,
                        "snippet": snippet(node.lineno),
                        "question": f"در خط {node.lineno} مقدار متغیر «{var_name}» دقیقاً چطور محاسبه می‌شود و اگر ترتیب این خط با خط بعدی عوض شود چه اتفاقی می‌افتد؟",
                    }
                )
        elif isinstance(node, (ast.For, ast.While)):
            questions.append(
                {
                    "line": node.lineno,
                    "snippet": snippet(node.lineno),
                    "question": f"حلقه در خط {node.lineno} دقیقاً چند بار تکرار می‌شود و شرط توقف آن چیست؟",
                }
            )

    if len(questions) < 3:
        questions.append(
            {
                "line": 1,
                "snippet": snippet(1),
                "question": "اگر یکی از ورودی‌های مسئله صفر یا عدد اعشاری باشد، خروجی دقیق برنامه‌ات خط‌به‌خط چه خواهد بود؟",
            }
        )

    # Deduplicate by line
    seen_lines: set[int] = set()
    unique: list[dict[str, Any]] = []
    for q in questions:
        if q["line"] not in seen_lines:
            seen_lines.add(q["line"])
            unique.append(q)
    return unique[:4]


class UnionFind:
    def __init__(self) -> None:
        self.parent: dict[str, str] = {}

    def find(self, x: str) -> str:
        if x not in self.parent:
            self.parent[x] = x
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a: str, b: str) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra != rb:
            self.parent[ra] = rb


def _canonical_user_key(uid: str) -> tuple[int, str]:
    try:
        return (int(uid), uid)
    except ValueError:
        return (0, uid)


def analyze(payload: dict[str, Any]) -> dict[str, Any]:
    threshold = float(payload.get("threshold", 0.75))
    max_df_ratio = float(payload.get("max_df_ratio", 0.45))
    min_df_cohort = int(payload.get("min_df_cohort", 6))
    min_ast_tokens = int(payload.get("min_ast_tokens", 12))
    min_distinct_fps = int(payload.get("min_distinct_fps", 3))
    module_name = str(payload.get("module_name") or "S0")
    all_pairs: list[dict[str, Any]] = []
    all_ai_signals: dict[str, dict[str, list[dict[str, str]]]] = {}
    all_stylometry: dict[str, dict[str, dict[str, Any]]] = {}
    all_canary_sims: dict[str, dict[str, dict[str, float]]] = {}
    all_strategies: dict[str, list[dict[str, Any]]] = {}
    all_submission_fps: dict[str, dict[str, list[str]]] = {}
    all_cross_term_matches: dict[str, dict[str, dict[str, Any]]] = {}
    dropped_common_fps_total = 0
    skipped_short_submissions_total = 0

    for q in payload.get("questions", []):
        qid = str(q["question_id"])
        starter_codes: list[str] = []
        if str(q.get("starter_code") or "").strip():
            starter_codes.append(str(q["starter_code"]))
        for sc in q.get("starter_codes") or []:
            if str(sc).strip():
                starter_codes.append(str(sc))

        starter_fps: set[str] = set()
        for sc in starter_codes:
            starter_fps.update(_winnow(_ast_tokens(sc)).keys())

        solution_code = str(q.get("solution_code") or "")
        solution_fps = (
            set(_winnow(_ast_tokens(solution_code)).keys()) - starter_fps
            if solution_code.strip()
            else set()
        )
        ai_canary_fps_list = [
            set(_winnow(_ast_tokens(c)).keys()) - starter_fps
            for c in (q.get("ai_canary_codes") or [])
            if str(c).strip()
        ]

        q_ai: dict[str, list[dict[str, str]]] = {}
        q_style: dict[str, dict[str, Any]] = {}
        q_canary: dict[str, dict[str, float]] = {}
        q_sub_fps: dict[str, list[str]] = {}
        q_cross_term: dict[str, dict[str, Any]] = {}
        archived_entries: list[tuple[set[str], dict[str, Any]]] = []
        for arch in q.get("archived_submissions") or []:
            arch_fps = {str(h) for h in (arch.get("fp_hashes") or []) if h} - starter_fps
            if len(arch_fps) >= min_distinct_fps:
                archived_entries.append((arch_fps, arch))
        strategy_counter: Counter[str] = Counter()
        passing_count = 0
        prepared: list[dict[str, Any]] = []

        for sub in q.get("submissions", []):
            uid = str(sub["user_id"])
            code = str(sub.get("code") or "")
            score = sub.get("score") or 0
            q_ai[uid] = _detect_ai_signals(code, module_name)
            q_style[uid] = _extract_stylometry(code)

            if score >= 1:
                passing_count += 1
                strategy_counter[_classify_strategy(code)] += 1

            tokens = _ast_tokens(code)
            raw_fps = _winnow(tokens)
            fps = {h: lines for h, lines in raw_fps.items() if h not in starter_fps}
            fp_keys = set(fps.keys())

            if len(tokens) >= min_ast_tokens and len(fp_keys) >= min_distinct_fps:
                q_sub_fps[uid] = sorted(fp_keys)[:64]

                # Cross-semester / cross-section archive comparison
                best_arch_sim = 0.0
                best_arch_meta: dict[str, Any] | None = None
                for arch_fps, arch_meta in archived_entries:
                    aj, ac = _fp_similarity(fp_keys, arch_fps)
                    sim_val = max(aj, ac)
                    if sim_val > best_arch_sim:
                        best_arch_sim = sim_val
                        best_arch_meta = arch_meta
                if best_arch_meta is not None and best_arch_sim >= threshold:
                    q_cross_term[uid] = {
                        "similarity": round(best_arch_sim * 100, 1),
                        "course_instance_name": str(best_arch_meta.get("course_instance_name") or ""),
                        "assessment_tid": str(best_arch_meta.get("assessment_tid") or ""),
                        "uid": str(best_arch_meta.get("uid") or ""),
                    }

            # Compare against reference solution & AI canaries BEFORE class Max-DF drop
            # so widespread copying of a canary/solution is still detected.
            sol_j, sol_c = (
                _fp_similarity(fp_keys, solution_fps) if len(tokens) >= 8 else (0.0, 0.0)
            )
            best_canary = 0.0
            if len(tokens) >= 8:
                for cfps in ai_canary_fps_list:
                    cj, cc = _fp_similarity(fp_keys, cfps)
                    best_canary = max(best_canary, cj, cc)

            q_canary[uid] = {
                "solution_similarity": round(max(sol_j, sol_c) * 100, 1),
                "ai_canary_similarity": round(best_canary * 100, 1),
            }

            if len(tokens) < min_ast_tokens or len(fps) < min_distinct_fps:
                skipped_short_submissions_total += 1
                continue

            prepared.append(
                {
                    "user_id": uid,
                    "submission_id": str(sub["submission_id"]),
                    "submitted_at_ts": sub.get("submitted_at_ts"),
                    "fps": fps,
                    "fp_keys": fp_keys,
                    "failed_error_hashes": set(sub.get("failed_error_hashes") or []),
                }
            )

        all_ai_signals[qid] = q_ai
        all_stylometry[qid] = q_style
        all_canary_sims[qid] = q_canary
        all_submission_fps[qid] = q_sub_fps
        all_cross_term_matches[qid] = q_cross_term
        all_strategies[qid] = [
            {
                "label": label,
                "count": cnt,
                "pct": round((cnt / passing_count) * 100) if passing_count else 0,
            }
            for label, cnt in strategy_counter.most_common()
        ]

        # MOSS-style Max-DF boilerplate filtering & smooth IDF weighting for cohorts >= min_df_cohort
        n_docs = len(prepared)
        doc_freq: Counter[str] = Counter()
        for item in prepared:
            for h in item["fp_keys"]:
                doc_freq[h] += 1

        dropped_fps: set[str] = set()
        fp_weights: dict[str, float] = {}
        if n_docs >= min_df_cohort:
            for h, df in doc_freq.items():
                if max_df_ratio < 1.0 and df >= 4 and (df / n_docs) > max_df_ratio:
                    dropped_fps.add(h)
                else:
                    fp_weights[h] = math.log((n_docs + 1) / (df + 1)) + 1.0
            dropped_common_fps_total += len(dropped_fps)
        else:
            for h in doc_freq:
                fp_weights[h] = 1.0

        filtered_prepared: list[dict[str, Any]] = []
        for item in prepared:
            if dropped_fps:
                kept_fps = {h: lines for h, lines in item["fps"].items() if h not in dropped_fps}
                kept_keys = set(kept_fps.keys())
            else:
                kept_fps = item["fps"]
                kept_keys = item["fp_keys"]
            if len(kept_keys) < min_distinct_fps:
                continue
            filtered_prepared.append({**item, "fps": kept_fps, "fp_keys": kept_keys})

        uf = UnionFind()
        q_pairs: list[dict[str, Any]] = []

        for i in range(len(filtered_prepared)):
            a = filtered_prepared[i]
            for j in range(i + 1, len(filtered_prepared)):
                b = filtered_prepared[j]
                jaccard, containment = _weighted_fp_similarity(
                    a["fp_keys"], b["fp_keys"], fp_weights
                )
                if max(jaccard, containment) < threshold:
                    continue

                # Canonicalize pair ordering (user_id_a < user_id_b) for deterministic review carry-over
                first, second = (
                    (a, b)
                    if _canonical_user_key(a["user_id"]) <= _canonical_user_key(b["user_id"])
                    else (b, a)
                )

                inter = first["fp_keys"] & second["fp_keys"]
                lines_a = sorted({ln for h in inter for ln in first["fps"][h]})
                lines_b = sorted({ln for h in inter for ln in second["fps"][h]})
                shared_bug = bool(first["failed_error_hashes"] & second["failed_error_hashes"])
                time_gap = None
                if first["submitted_at_ts"] is not None and second["submitted_at_ts"] is not None:
                    time_gap = abs(int(first["submitted_at_ts"]) - int(second["submitted_at_ts"]))

                uf.union(first["user_id"], second["user_id"])
                q_pairs.append(
                    {
                        "question_id": qid,
                        "user_id_a": first["user_id"],
                        "user_id_b": second["user_id"],
                        "submission_id_a": first["submission_id"],
                        "submission_id_b": second["submission_id"],
                        "ast_similarity": round(jaccard * 100, 1),
                        "containment": round(containment * 100, 1),
                        "shared_bug_signal": shared_bug,
                        "time_gap_seconds": time_gap,
                        "matched_lines": {"a": lines_a, "b": lines_b},
                    }
                )

        root_to_cluster: dict[str, int] = {}
        for pair in q_pairs:
            root = uf.find(pair["user_id_a"])
            if root not in root_to_cluster:
                root_to_cluster[root] = len(root_to_cluster) + 1
            pair["cluster_id"] = root_to_cluster[root]

        q_pairs.sort(key=lambda p: (p["ast_similarity"], p["containment"]), reverse=True)
        all_pairs.extend(q_pairs)

    return {
        "pairs": all_pairs,
        "ai_signals": all_ai_signals,
        "stylometry": all_stylometry,
        "canary_sims": all_canary_sims,
        "strategies": all_strategies,
        "submission_fps": all_submission_fps,
        "cross_term_matches": all_cross_term_matches,
        "stats": {
            "dropped_common_fps": dropped_common_fps_total,
            "skipped_short_submissions": skipped_short_submissions_total,
        },
    }


def main() -> None:
    raw = sys.stdin.read()
    payload = json.loads(raw) if raw.strip() else {}
    if "--oral-defense" in sys.argv:
        questions = generate_oral_defense_questions(str(payload.get("code") or ""))
        sys.stdout.write(json.dumps({"questions": questions}, ensure_ascii=False))
        return
    result = analyze(payload)
    sys.stdout.write(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
