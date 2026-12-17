#!/usr/bin/env python3
"""AST-based structural plagiarism (Winnowing v2 with local alpha-renaming & obfuscation normalization),
AI/LLM footprint & syllabus policy, multi-dimensional stylometry, strategy clustering,
reference/AI canary diffing, and personalized oral defense question generator for Python submissions.
"""

from __future__ import annotations

import ast
import difflib
import hashlib
import io
import json
import math
import re
import sys
import tokenize
from collections import Counter, defaultdict
from typing import Any

ALGO_VERSION = 2
ARCHIVE_BOTTOM_K = 256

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
        "any",
        "all",
        "reversed",
    }
)

LOOP_CONVENTION_VARS = frozenset({"i", "j", "k", "m", "n", "x", "y", "z", "_"})

EARLY_MODULE_NAMES = frozenset(
    {"S0", "S1", "S2", "C0", "C1", "INTRODUCTION", "CONTROLFLOW", "BASICS", "WEEK1", "WEEK2"}
)

ADVANCED_STDLIB_MODULES = frozenset(
    {"itertools", "functools", "collections", "heapq", "bisect", "re", "operator", "dataclasses"}
)

ENGLISH_LLM_COMMENT_RE = re.compile(
    r"#\s*(?:\d+[\.\)]\s*)?(Read|Get|Input|Calculate|Compute|Check|Print|Output|Display|Convert|Initialize|Define|Handle|Validate|Return|Iterate|Loop|Find|Store|Update|Parse)\b",
    re.IGNORECASE,
)

PERSIAN_LLM_COMMENT_RE = re.compile(
    r"#\s*(?:(?:گام|مرحله)\s*[۰-۹0-9]+\s*[:\-\.]?\s*|[۰-۹0-9]+[\.\)]\s*)?"
    r"(دریافت|ورودی|خواندن|محاسبه|بررسی|چاپ|خروجی|نمایش|تبدیل|تعریف|مقداردهی|پیمایش|پیدا کردن|ذخیره|به‌روزرسانی|اعتبارسنجی|بازگرداندن)\b"
)

STRUCTURED_DOCSTRING_RE = re.compile(
    r"(^|\n)\s*(Args|Arguments|Parameters|Returns|Raises|Yields|Examples|ورودی|خروجی|پارامترها)\s*:",
    re.IGNORECASE,
)

LLM_UNICODE_TELLS = ("—", "–", "“", "”", "‘", "’", "…", "→", "≤", "≥", "×")

PERSIAN_CHAR_RE = re.compile(r"[\u0600-\u06FF]")
LATIN_WORD_RE = re.compile(r"[A-Za-z]{3,}")
PEP8_BINOP_RE = re.compile(r"(\w|\))\s*([+\-*/%]=?|==|!=|<=|>=|=)\s*(\w|\(|['\"])")
PEP8_BINOP_GOOD_RE = re.compile(r"(\w|\)) ([+\-*/%]=?|==|!=|<=|>=|=) (\w|\(|['\"])")


def _extract_comments(code: str) -> list[tuple[str, int]]:
    comments: list[tuple[str, int]] = []
    try:
        reader = io.StringIO(code).readline
        for tok in tokenize.generate_tokens(reader):
            if tok.type == tokenize.COMMENT:
                comments.append((tok.string, tok.start[0]))
    except (tokenize.TokenError, IndentationError):
        for idx, line in enumerate(code.splitlines(), start=1):
            stripped = line.strip()
            if stripped.startswith("#"):
                comments.append((stripped, idx))
    return comments


def _is_constant_bool(node: ast.AST) -> bool | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, bool):
        return node.value
    return None


def _collect_loaded_names(stmts: list[ast.stmt]) -> set[str]:
    loaded: set[str] = set()
    for stmt in stmts:
        for node in ast.walk(stmt):
            if isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Load, ast.Del)):
                loaded.add(node.id)
    return loaded


def _normalize_stmt_list(stmts: list[ast.stmt], prune_unused_literals: bool = True) -> list[ast.stmt]:
    loaded_names = _collect_loaded_names(stmts) if prune_unused_literals else set()
    out: list[ast.stmt] = []

    for stmt in stmts:
        if isinstance(stmt, ast.Pass):
            continue
        if isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Constant):
            continue

        if isinstance(stmt, ast.If):
            const_test = _is_constant_bool(stmt.test)
            if const_test is True:
                out.extend(_normalize_stmt_list(stmt.body, prune_unused_literals=False))
                continue
            if const_test is False:
                out.extend(_normalize_stmt_list(stmt.orelse, prune_unused_literals=False))
                continue
            stmt.body = _normalize_stmt_list(stmt.body, prune_unused_literals=False)
            stmt.orelse = _normalize_stmt_list(stmt.orelse, prune_unused_literals=False)
            if not stmt.body and not stmt.orelse:
                continue
            out.append(stmt)
            continue

        if isinstance(stmt, ast.While):
            if _is_constant_bool(stmt.test) is False:
                continue
            stmt.body = _normalize_stmt_list(stmt.body, prune_unused_literals=False)
            stmt.orelse = _normalize_stmt_list(stmt.orelse, prune_unused_literals=False)
            out.append(stmt)
            continue

        if isinstance(stmt, (ast.For, ast.AsyncFor)):
            stmt.body = _normalize_stmt_list(stmt.body, prune_unused_literals=False)
            stmt.orelse = _normalize_stmt_list(stmt.orelse, prune_unused_literals=False)
            out.append(stmt)
            continue

        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            stmt.body = _normalize_stmt_list(stmt.body, prune_unused_literals=True)
            out.append(stmt)
            continue

        if isinstance(stmt, ast.ClassDef):
            stmt.body = _normalize_stmt_list(stmt.body, prune_unused_literals=False)
            out.append(stmt)
            continue

        if isinstance(stmt, ast.Try):
            stmt.body = _normalize_stmt_list(stmt.body, prune_unused_literals=False)
            for h in stmt.handlers:
                h.body = _normalize_stmt_list(h.body, prune_unused_literals=False)
            stmt.orelse = _normalize_stmt_list(stmt.orelse, prune_unused_literals=False)
            stmt.finalbody = _normalize_stmt_list(stmt.finalbody, prune_unused_literals=False)
            out.append(stmt)
            continue

        if isinstance(stmt, (ast.With, ast.AsyncWith)):
            stmt.body = _normalize_stmt_list(stmt.body, prune_unused_literals=False)
            out.append(stmt)
            continue

        # Conservatively prune pure unused constant assignments: x = 123 where x is never loaded
        if (
            prune_unused_literals
            and isinstance(stmt, ast.Assign)
            and len(stmt.targets) == 1
            and isinstance(stmt.targets[0], ast.Name)
            and isinstance(stmt.value, ast.Constant)
            and stmt.targets[0].id not in loaded_names
        ):
            continue

        out.append(stmt)
        if isinstance(stmt, (ast.Return, ast.Raise, ast.Break, ast.Continue)):
            break

    return out


def _ast_node_tokens(node: ast.AST) -> list[tuple[str, int]]:
    tokens: list[tuple[str, int]] = []

    def norm_id(name: str) -> str:
        if name in BUILTINS_KEEP:
            return f"BI:{name}"
        return f"ID:{name}"

    def visit(n: ast.AST) -> None:
        lineno = getattr(n, "lineno", 0)
        if (
            isinstance(n, ast.Expr)
            and isinstance(n.value, ast.Constant)
            and isinstance(n.value.value, str)
        ):
            return

        if isinstance(n, ast.Name):
            tokens.append((norm_id(n.id), lineno))
            return
        if isinstance(n, ast.arg):
            tokens.append((norm_id(n.arg), lineno))
            return
        if isinstance(n, ast.Constant):
            if isinstance(n.value, bool):
                tokens.append(("BOOL", lineno))
            elif isinstance(n.value, (int, float, complex)):
                tokens.append(("NUM", lineno))
            elif isinstance(n.value, str):
                tokens.append(("STR", lineno))
            else:
                tokens.append(("CONST", lineno))
            return
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            tokens.append(("FUNCDEF", lineno))
            for child in ast.iter_child_nodes(n):
                visit(child)
            return
        if isinstance(n, ast.Attribute):
            visit(n.value)
            tokens.append((f"ATTR:{n.attr}", lineno))
            return

        if not isinstance(n, (ast.Module, ast.Load, ast.Store, ast.Del, ast.arguments)):
            tokens.append((type(n).__name__, lineno))

        for child in ast.iter_child_nodes(n):
            visit(child)

    visit(node)
    return tokens


def _canonical_token_stream_signature(tokens: list[tuple[str, int]]) -> str:
    local_map: dict[str, str] = {}
    parts: list[str] = []
    for tok, _ in tokens:
        if tok.startswith("ID:"):
            mapped = local_map.get(tok)
            if mapped is None:
                mapped = f"L{len(local_map)}"
                local_map[tok] = mapped
            parts.append(mapped)
        else:
            parts.append(tok)
    return hashlib.blake2b("|".join(parts).encode("utf-8"), digest_size=8).hexdigest()


def _ast_token_segments(code: str, normalize_obfuscation: bool = True) -> list[list[tuple[str, int]]]:
    """Return independent token segments (canonicalized top-level functions separated from body)
    so k-grams never cross unrelated top-level function boundaries."""
    try:
        tree = ast.parse(code)
    except SyntaxError:
        fb = _fallback_tokens(code)
        return [fb] if fb else []

    if normalize_obfuscation:
        tree.body = _normalize_stmt_list(tree.body, prune_unused_literals=True)

    func_segments: list[tuple[str, list[tuple[str, int]]]] = []
    main_stmts: list[ast.stmt] = []

    for stmt in tree.body:
        if normalize_obfuscation and isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            ftoks = _ast_node_tokens(stmt)
            if ftoks:
                func_segments.append((_canonical_token_stream_signature(ftoks), ftoks))
        else:
            main_stmts.append(stmt)

    segments: list[list[tuple[str, int]]] = []
    if normalize_obfuscation:
        func_segments.sort(key=lambda item: item[0])
    for _, ftoks in func_segments:
        segments.append(ftoks)

    if main_stmts:
        mod = ast.Module(body=main_stmts, type_ignores=[])
        mtoks = _ast_node_tokens(mod)
        if mtoks:
            segments.append(mtoks)

    return segments


def _ast_tokens(code: str, normalize_obfuscation: bool = True) -> list[tuple[str, int]]:
    segs = _ast_token_segments(code, normalize_obfuscation=normalize_obfuscation)
    flat: list[tuple[str, int]] = []
    for seg in segs:
        flat.extend(seg)
    return flat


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
                tokens.append(
                    (f"BI:{tok.string}" if tok.string in BUILTINS_KEEP else f"ID:{tok.string}", tok.start[0])
                )
            elif tok.type == tokenize.NUMBER:
                tokens.append(("NUM", tok.start[0]))
            elif tok.type == tokenize.STRING:
                tokens.append(("STR", tok.start[0]))
            else:
                tokens.append((tok.string, tok.start[0]))
    except (tokenize.TokenError, IndentationError):
        pass
    return tokens


def _hash_local_kgram(chunk: list[tuple[str, int]]) -> str:
    """Alpha-rename identifiers locally within the k-gram window so inserting/renaming
    unrelated variables earlier in the file never shifts hashes."""
    local_map: dict[str, str] = {}
    norm_parts: list[str] = []
    for tok, _ in chunk:
        if tok.startswith("ID:"):
            mapped = local_map.get(tok)
            if mapped is None:
                mapped = f"L{len(local_map)}"
                local_map[tok] = mapped
            norm_parts.append(mapped)
        else:
            norm_parts.append(tok)
    sig = "|".join(norm_parts)
    return hashlib.blake2b(sig.encode("utf-8"), digest_size=8).hexdigest()


def _extract_all_kgram_hashes(
    segments: list[list[tuple[str, int]]],
    k: int = 5,
) -> set[str]:
    hashes: set[str] = set()
    for tokens in segments:
        n = len(tokens)
        if n == 0:
            continue
        if n < k:
            hashes.add(_hash_local_kgram(tokens))
            continue
        for i in range(n - k + 1):
            hashes.add(_hash_local_kgram(tokens[i : i + k]))
    return hashes


def _winnow_segments(
    segments: list[list[tuple[str, int]]],
    k: int = 5,
    window: int = 4,
    excluded_hashes: set[str] | None = None,
) -> dict[str, set[int]]:
    """Winnow each independent segment; split on excluded (starter) k-grams BEFORE
    sliding the window so starter code never leaks or shadows adjacent student code."""
    excl = excluded_hashes or set()
    fingerprints: dict[str, set[int]] = defaultdict(set)

    for tokens in segments:
        n = len(tokens)
        if n == 0:
            continue
        if n < k:
            h = _hash_local_kgram(tokens)
            if h not in excl:
                fingerprints[h].update(ln for _, ln in tokens if ln > 0)
            continue

        runs: list[list[tuple[str, set[int]]]] = []
        current_run: list[tuple[str, set[int]]] = []
        for i in range(n - k + 1):
            chunk = tokens[i : i + k]
            h = _hash_local_kgram(chunk)
            if h in excl:
                if current_run:
                    runs.append(current_run)
                    current_run = []
                continue
            lines = {ln for _, ln in chunk if ln > 0}
            current_run.append((h, lines))
        if current_run:
            runs.append(current_run)

        for run_kgrams in runs:
            if len(run_kgrams) <= window:
                for h, lines in run_kgrams:
                    fingerprints[h].update(lines)
                continue
            for i in range(len(run_kgrams) - window + 1):
                win = run_kgrams[i : i + window]
                min_idx = 0
                for j in range(1, window):
                    if win[j][0] <= win[min_idx][0]:
                        min_idx = j
                h, lines = win[min_idx]
                fingerprints[h].update(lines)

    return dict(fingerprints)


def _winnow(
    tokens: list[tuple[str, int]],
    k: int = 5,
    window: int = 4,
    excluded_hashes: set[str] | None = None,
) -> dict[str, set[int]]:
    return _winnow_segments([tokens], k=k, window=window, excluded_hashes=excluded_hashes)


def _fp_similarity(
    keys_a: set[str],
    keys_b: set[str],
    min_shared_fps: int = 1,
    min_containment_len_ratio: float = 0.0,
    large_block_fps: int = 8,
) -> tuple[float, float, int]:
    if not keys_a or not keys_b:
        return 0.0, 0.0, 0
    inter = keys_a & keys_b
    shared = len(inter)
    if shared < min_shared_fps:
        return 0.0, 0.0, shared
    jaccard = shared / len(keys_a | keys_b)
    min_len = min(len(keys_a), len(keys_b))
    max_len = max(len(keys_a), len(keys_b))
    raw_containment = shared / min_len
    len_ratio = min_len / max_len if max_len > 0 else 0.0
    if min_containment_len_ratio > 0 and len_ratio < min_containment_len_ratio and shared < large_block_fps:
        containment = jaccard
    else:
        containment = raw_containment
    return jaccard, containment, shared


def _weighted_fp_similarity(
    keys_a: set[str],
    keys_b: set[str],
    weights: dict[str, float],
    min_shared_fps: int = 4,
    min_containment_len_ratio: float = 0.35,
    large_block_fps: int = 8,
) -> tuple[float, float, int]:
    if not keys_a or not keys_b:
        return 0.0, 0.0, 0
    inter = keys_a & keys_b
    shared = len(inter)
    if shared < min_shared_fps:
        return 0.0, 0.0, shared
    w_inter = sum(weights.get(h, 1.0) for h in inter)
    w_a = sum(weights.get(h, 1.0) for h in keys_a)
    w_b = sum(weights.get(h, 1.0) for h in keys_b)
    w_union = w_a + w_b - w_inter
    min_w = min(w_a, w_b)
    if w_union <= 0 or min_w <= 0:
        return 0.0, 0.0, shared
    jaccard = w_inter / w_union
    raw_containment = w_inter / min_w
    min_len = min(len(keys_a), len(keys_b))
    max_len = max(len(keys_a), len(keys_b))
    len_ratio = min_len / max_len if max_len > 0 else 0.0
    if len_ratio < min_containment_len_ratio and shared < large_block_fps:
        containment = jaccard
    else:
        containment = raw_containment
    return jaccard, containment, shared


def _extract_unusual_identifiers(code: str, starter_vars: set[str] | None = None) -> set[str]:
    excl = starter_vars or set()
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return set()
    ids: set[str] = set()
    for node in ast.walk(tree):
        name: str | None = None
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            name = node.id
        elif isinstance(node, ast.arg):
            name = node.arg
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            name = node.name
        if (
            name
            and len(name) >= 3
            and name not in BUILTINS_KEEP
            and name not in LOOP_CONVENTION_VARS
            and name not in excl
        ):
            ids.add(name)
    return ids


def _identifier_jaccard(ids_a: set[str], ids_b: set[str], min_shared: int = 3) -> tuple[float, list[str]]:
    if not ids_a or not ids_b:
        return 0.0, []
    inter = ids_a & ids_b
    if len(inter) < min_shared:
        return 0.0, sorted(inter)
    return len(inter) / len(ids_a | ids_b), sorted(inter)


def _extract_starter_profile(starter_codes: list[str]) -> dict[str, Any]:
    """Capture constructs, variables, docstrings, and comments already present in starter files
    so honest students who keep instructor templates are never penalized."""
    profile: dict[str, Any] = {
        "var_names": set(),
        "comment_texts": set(),
        "docstring_hashes": set(),
        "ast_node_count": 0,
        "counts": Counter(),
        "imports": set(),
    }
    for sc in starter_codes:
        for text, _ in _extract_comments(sc):
            profile["comment_texts"].add(text.strip())
        try:
            tree = ast.parse(sc)
        except SyntaxError:
            continue
        for node in ast.walk(tree):
            profile["ast_node_count"] += 1
            if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
                profile["var_names"].add(node.id)
            elif isinstance(node, ast.arg):
                profile["var_names"].add(node.arg)
                if node.annotation is not None:
                    profile["counts"]["type_hints"] += 1
            elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                profile["var_names"].add(node.name)
                if node.returns is not None:
                    profile["counts"]["type_hints"] += 1
                if (
                    node.body
                    and isinstance(node.body[0], ast.Expr)
                    and isinstance(node.body[0].value, ast.Constant)
                    and isinstance(node.body[0].value.value, str)
                    and len(node.body[0].value.value.strip()) >= 15
                ):
                    dh = hashlib.blake2b(
                        node.body[0].value.value.strip().encode("utf-8"), digest_size=8
                    ).hexdigest()
                    profile["docstring_hashes"].add(dh)
            elif isinstance(node, ast.AnnAssign):
                profile["counts"]["type_hints"] += 1
            elif isinstance(node, ast.If):
                if (
                    isinstance(node.test, ast.Compare)
                    and isinstance(node.test.left, ast.Name)
                    and node.test.left.id == "__name__"
                ):
                    profile["counts"]["main_guard"] += 1
            elif isinstance(node, (ast.ListComp, ast.DictComp, ast.SetComp, ast.GeneratorExp)):
                profile["counts"]["comprehension"] += 1
            elif isinstance(node, ast.Lambda):
                profile["counts"]["lambda"] += 1
            elif isinstance(node, ast.Try):
                profile["counts"]["try_except"] += 1
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    profile["imports"].add(alias.name.split(".")[0])
            elif isinstance(node, ast.ImportFrom) and node.module:
                profile["imports"].add(node.module.split(".")[0])
    return profile


def _max_nesting_depth(node: ast.AST, current: int = 0) -> int:
    best = current
    for child in ast.iter_child_nodes(node):
        inc = 1 if isinstance(child, (ast.If, ast.For, ast.AsyncFor, ast.While, ast.Try, ast.With, ast.AsyncWith)) else 0
        best = max(best, _max_nesting_depth(child, current + inc))
    return best


def _extract_stylometry(
    code: str,
    starter_profile: dict[str, Any] | None = None,
    construct_codes: list[str] | None = None,
) -> dict[str, Any]:
    sp = starter_profile or {}
    starter_vars: set[str] = sp.get("var_names", set())
    starter_comments: set[str] = sp.get("comment_texts", set())
    starter_nodes: int = int(sp.get("ast_node_count", 0))

    raw_comments = _extract_comments(code)
    student_comments = [text for text, _ in raw_comments if text.strip() not in starter_comments]
    comment_lines = len(student_comments)

    non_empty_lines = [ln for ln in code.splitlines() if ln.strip()]
    code_only_lines = [ln for ln in non_empty_lines if not ln.strip().startswith("#")]
    code_lines = len(code_only_lines)
    total_lines = max(1, len(code.splitlines()))
    blank_lines = sum(1 for ln in code.splitlines() if not ln.strip())
    blank_line_ratio = round(blank_lines / total_lines, 2)
    comment_density = round(comment_lines / max(1, code_lines), 2)

    fa_comments = sum(1 for c in student_comments if PERSIAN_CHAR_RE.search(c))
    en_comments = sum(1 for c in student_comments if not PERSIAN_CHAR_RE.search(c) and LATIN_WORD_RE.search(c))
    if comment_lines == 0:
        comment_lang = "none"
    elif fa_comments > 0 and en_comments > 0:
        comment_lang = "mixed"
    elif fa_comments > 0:
        comment_lang = "fa"
    elif en_comments > 0:
        comment_lang = "en"
    else:
        comment_lang = "none"

    # PEP8 operator spacing ratio on non-comment code lines
    code_text_no_comments = "\n".join(code_only_lines)
    total_ops = len(PEP8_BINOP_RE.findall(code_text_no_comments))
    good_ops = len(PEP8_BINOP_GOOD_RE.findall(code_text_no_comments))
    pep8_spacing_ratio = round(good_ops / total_ops, 2) if total_ops >= 3 else 0.0

    # Quote style from string tokens
    single_q = 0
    double_q = 0
    try:
        for tok in tokenize.generate_tokens(io.StringIO(code).readline):
            if tok.type == tokenize.STRING:
                s = tok.string.lstrip("rRbBuUfF")
                if s.startswith('"""') or s.startswith("'''"):
                    continue
                if s.startswith("'"):
                    single_q += 1
                elif s.startswith('"'):
                    double_q += 1
    except (tokenize.TokenError, IndentationError):
        pass
    if single_q + double_q == 0:
        quote_style = "none"
    elif single_q > 0 and double_q == 0:
        quote_style = "single"
    elif double_q > 0 and single_q == 0:
        quote_style = "double"
    elif single_q >= double_q * 3:
        quote_style = "single"
    elif double_q >= single_q * 3:
        quote_style = "double"
    else:
        quote_style = "mixed"

    try:
        tree = ast.parse(code)
    except SyntaxError:
        return {
            "var_count": 0,
            "avg_var_len": 0.0,
            "naming_style": "unknown",
            "comment_lines": comment_lines,
            "code_lines": code_lines,
            "comment_density": comment_density,
            "comment_lang": comment_lang,
            "pep8_spacing_ratio": pep8_spacing_ratio,
            "quote_style": quote_style,
            "string_format_style": "none",
            "blank_line_ratio": blank_line_ratio,
            "input_idiom": "other",
            "cyclomatic_complexity": 0,
            "max_nesting_depth": 0,
            "func_count": 0,
            "early_return_ratio": 0.0,
            "ast_node_count": 0,
            "construct_codes": sorted(set(construct_codes or [])),
        }

    var_names: set[str] = set()
    node_count = 0
    has_fstring = False
    has_dot_format = False
    has_pct_format = False
    has_map_split = False
    has_comp_split = False
    has_input_call = False
    cyclomatic = 1
    func_count = 0
    early_return_funcs = 0

    for node in ast.walk(tree):
        node_count += 1
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            if node.id not in BUILTINS_KEEP and node.id not in starter_vars:
                var_names.add(node.id)
        elif isinstance(node, ast.arg):
            if node.arg not in starter_vars:
                var_names.add(node.arg)
        elif isinstance(node, ast.JoinedStr):
            has_fstring = True
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Attribute) and node.func.attr == "format":
                has_dot_format = True
            elif isinstance(node.func, ast.Name) and node.func.id == "map":
                for arg in node.args:
                    if isinstance(arg, ast.Call) and isinstance(arg.func, ast.Attribute) and arg.func.attr == "split":
                        has_map_split = True
            elif isinstance(node.func, ast.Name) and node.func.id == "input":
                has_input_call = True
        elif isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mod) and isinstance(node.left, ast.Constant) and isinstance(node.left.value, str):
            has_pct_format = True
        elif isinstance(node, ast.ListComp):
            for gen in node.generators:
                if isinstance(gen.iter, ast.Call) and isinstance(gen.iter.func, ast.Attribute) and gen.iter.func.attr == "split":
                    has_comp_split = True
        elif isinstance(node, (ast.If, ast.For, ast.AsyncFor, ast.While, ast.ExceptHandler, ast.IfExp)):
            cyclomatic += 1
        elif isinstance(node, ast.BoolOp):
            cyclomatic += max(0, len(node.values) - 1)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            func_count += 1
            for stmt in node.body[:-1]:
                if isinstance(stmt, ast.If) and any(isinstance(b, ast.Return) for b in stmt.body):
                    early_return_funcs += 1
                    break

    net_ast_nodes = max(0, node_count - starter_nodes)
    max_depth = _max_nesting_depth(tree, 0)
    early_return_ratio = round(early_return_funcs / func_count, 2) if func_count > 0 else 0.0

    if has_fstring:
        string_format_style = "fstring"
    elif has_dot_format:
        string_format_style = "format"
    elif has_pct_format:
        string_format_style = "percent"
    else:
        string_format_style = "none"

    if has_map_split:
        input_idiom = "map_split"
    elif has_comp_split:
        input_idiom = "comp_split"
    elif has_input_call:
        input_idiom = "single_input"
    else:
        input_idiom = "other"

    meaningful_vars = {v for v in var_names if v not in LOOP_CONVENTION_VARS}
    var_count = len(meaningful_vars)

    if not meaningful_vars:
        avg_len = round(sum(len(v) for v in var_names) / len(var_names), 1) if var_names else 0.0
        style = "none" if not var_names else "insufficient"
    else:
        avg_len = round(sum(len(v) for v in meaningful_vars) / len(meaningful_vars), 1)
        if var_count < 4:
            style = "insufficient"
        else:
            single_cnt = sum(1 for v in meaningful_vars if len(v) <= 2)
            snake_cnt = sum(1 for v in meaningful_vars if "_" in v and v.islower())
            camel_cnt = sum(1 for v in meaningful_vars if any(c.isupper() for c in v) and "_" not in v)
            lower_word_cnt = sum(1 for v in meaningful_vars if len(v) >= 3 and v.islower() and "_" not in v)

            if single_cnt >= var_count * 0.6:
                style = "single_char"
            elif snake_cnt > camel_cnt and snake_cnt >= 2:
                style = "snake_case"
            elif camel_cnt > snake_cnt and camel_cnt >= 2:
                style = "camelCase"
            elif lower_word_cnt + snake_cnt >= var_count * 0.7:
                style = "lowercase_word"
            else:
                style = "mixed"

    return {
        "var_count": var_count,
        "avg_var_len": avg_len,
        "naming_style": style,
        "comment_lines": comment_lines,
        "code_lines": code_lines,
        "comment_density": comment_density,
        "comment_lang": comment_lang,
        "pep8_spacing_ratio": pep8_spacing_ratio,
        "quote_style": quote_style,
        "string_format_style": string_format_style,
        "blank_line_ratio": blank_line_ratio,
        "input_idiom": input_idiom,
        "cyclomatic_complexity": cyclomatic,
        "max_nesting_depth": max_depth,
        "func_count": func_count,
        "early_return_ratio": early_return_ratio,
        "ast_node_count": net_ast_nodes,
        "construct_codes": sorted(set(construct_codes or [])),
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


def _resolve_is_early(module_name: str | None, module_number: int | None) -> bool:
    if module_number is not None:
        return module_number <= 2
    if module_name:
        cleaned = re.sub(r"[\s_\-]+", "", module_name).upper()
        if cleaned in EARLY_MODULE_NAMES:
            return True
    return False


def _detect_ai_signals(
    code: str,
    is_early: bool,
    starter_profile: dict[str, Any] | None = None,
    allowed_constructs: set[str] | None = None,
    disallowed_constructs: set[str] | None = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Detect weighted AI/LLM & untaught syllabus signals strictly beyond starter code.
    Returns (signals, observed_construct_codes)."""
    sp = starter_profile or {}
    starter_counts: Counter[str] = sp.get("counts", Counter())
    starter_docstrings: set[str] = sp.get("docstring_hashes", set())
    starter_comments: set[str] = sp.get("comment_texts", set())
    starter_imports: set[str] = sp.get("imports", set())
    allowed = allowed_constructs or set()
    disallowed = disallowed_constructs or set()

    signals: list[dict[str, Any]] = []
    observed: set[str] = set()

    def is_checked(code_key: str, default_early_only: bool) -> bool:
        if code_key in allowed:
            return False
        if code_key in disallowed:
            return True
        return is_early if default_early_only else True

    try:
        tree = ast.parse(code)
    except SyntaxError:
        return signals, []

    type_hint_count = 0
    type_hint_line = 0
    main_guard_count = 0
    main_guard_line = 0
    comp_count = 0
    comp_line = 0
    lambda_count = 0
    lambda_line = 0
    try_count = 0
    try_line = 0
    docstring_line = 0
    structured_docstring_line = 0
    sys_stdin_line = 0
    typing_import_line = 0
    walrus_line = 0
    match_line = 0
    advanced_stdlib_line = 0
    advanced_stdlib_names: set[str] = set()
    fstring_fmt_line = 0
    nested_ternary_line = 0
    star_unpack_line = 0
    for_loop_line = 0
    while_loop_line = 0
    function_def_line = 0
    recursion_line = 0
    class_def_line = 0
    import_stmt_line = 0
    file_io_line = 0
    list_type_line = 0
    dict_set_type_line = 0
    slicing_step_line = 0

    for node in ast.walk(tree):
        lineno = getattr(node, "lineno", 0)
        if isinstance(node, (ast.For, ast.AsyncFor)):
            for_loop_line = for_loop_line or lineno
        elif isinstance(node, ast.While):
            while_loop_line = while_loop_line or lineno
        elif isinstance(node, ast.ClassDef):
            class_def_line = class_def_line or lineno
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            function_def_line = function_def_line or lineno
            if node.returns is not None:
                type_hint_count += 1
                type_hint_line = type_hint_line or lineno
            for a in node.args.args:
                if a.annotation is not None:
                    type_hint_count += 1
                    type_hint_line = type_hint_line or lineno
            for sub in ast.walk(node):
                if (
                    isinstance(sub, ast.Call)
                    and isinstance(sub.func, ast.Name)
                    and sub.func.id == node.name
                ):
                    recursion_line = recursion_line or getattr(sub, "lineno", lineno)
            if (
                node.body
                and isinstance(node.body[0], ast.Expr)
                and isinstance(node.body[0].value, ast.Constant)
                and isinstance(node.body[0].value.value, str)
                and len(node.body[0].value.value.strip()) >= 20
            ):
                doc_val = node.body[0].value.value.strip()
                dh = hashlib.blake2b(doc_val.encode("utf-8"), digest_size=8).hexdigest()
                if dh not in starter_docstrings:
                    docstring_line = docstring_line or getattr(node.body[0], "lineno", lineno)
                    if STRUCTURED_DOCSTRING_RE.search(doc_val):
                        structured_docstring_line = structured_docstring_line or getattr(
                            node.body[0], "lineno", lineno
                        )
        elif isinstance(node, ast.AnnAssign):
            type_hint_count += 1
            type_hint_line = type_hint_line or lineno
        elif isinstance(node, ast.If):
            if (
                isinstance(node.test, ast.Compare)
                and isinstance(node.test.left, ast.Name)
                and node.test.left.id == "__name__"
            ):
                main_guard_count += 1
                main_guard_line = main_guard_line or lineno
        elif isinstance(node, (ast.ListComp, ast.DictComp, ast.SetComp, ast.GeneratorExp)):
            comp_count += 1
            comp_line = comp_line or lineno
        elif isinstance(node, ast.Lambda):
            lambda_count += 1
            lambda_line = lambda_line or lineno
        elif isinstance(node, ast.Try):
            try_count += 1
            try_line = try_line or lineno
        elif isinstance(node, ast.Attribute):
            if (
                isinstance(node.value, ast.Name)
                and node.value.id == "sys"
                and node.attr == "stdin"
            ):
                sys_stdin_line = sys_stdin_line or lineno
        elif isinstance(node, ast.ImportFrom):
            if node.module != "__future__":
                import_stmt_line = import_stmt_line or lineno
            mod_root = (node.module or "").split(".")[0]
            if mod_root == "sys" and any(a.name == "stdin" for a in node.names):
                sys_stdin_line = sys_stdin_line or lineno
            elif mod_root == "typing" and "typing" not in starter_imports:
                typing_import_line = typing_import_line or lineno
            elif mod_root in ADVANCED_STDLIB_MODULES and mod_root not in starter_imports:
                advanced_stdlib_names.add(mod_root)
                advanced_stdlib_line = advanced_stdlib_line or lineno
        elif isinstance(node, ast.Import):
            import_stmt_line = import_stmt_line or lineno
            for alias in node.names:
                mod_root = alias.name.split(".")[0]
                if mod_root == "typing" and "typing" not in starter_imports:
                    typing_import_line = typing_import_line or lineno
                elif mod_root in ADVANCED_STDLIB_MODULES and mod_root not in starter_imports:
                    advanced_stdlib_names.add(mod_root)
                    advanced_stdlib_line = advanced_stdlib_line or lineno
        elif isinstance(node, ast.List):
            list_type_line = list_type_line or lineno
        elif isinstance(node, (ast.Dict, ast.Set)):
            dict_set_type_line = dict_set_type_line or lineno
        elif isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Slice):
            if node.slice.step is not None:
                slicing_step_line = slicing_step_line or lineno
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
            if node.func.id == "open":
                file_io_line = file_io_line or lineno
            elif node.func.id == "list":
                list_type_line = list_type_line or lineno
            elif node.func.id in ("dict", "set"):
                dict_set_type_line = dict_set_type_line or lineno
        elif isinstance(node, ast.NamedExpr):
            walrus_line = walrus_line or lineno
        elif hasattr(ast, "Match") and isinstance(node, ast.Match):
            match_line = match_line or lineno
        elif isinstance(node, ast.FormattedValue) and node.format_spec is not None:
            fstring_fmt_line = fstring_fmt_line or lineno
        elif isinstance(node, ast.IfExp):
            if isinstance(node.body, ast.IfExp) or isinstance(node.orelse, ast.IfExp):
                nested_ternary_line = nested_ternary_line or lineno
        elif isinstance(node, ast.Starred):
            star_unpack_line = star_unpack_line or lineno

    if type_hint_count > starter_counts.get("type_hints", 0):
        observed.add("type_hints")
        if is_checked("type_hints", False):
            signals.append(
                {
                    "code": "type_hints",
                    "label": "استفاده از Type Hints (اضافه‌شده توسط دانشجو)",
                    "severity": "medium",
                    "line": type_hint_line,
                }
            )
    if typing_import_line:
        observed.add("typing_import")
        if is_checked("typing_import", False):
            signals.append(
                {
                    "code": "typing_import",
                    "label": "ایمپورت ماژول typing",
                    "severity": "strong",
                    "line": typing_import_line,
                }
            )
    if main_guard_count > starter_counts.get("main_guard", 0):
        observed.add("main_guard")
        if is_checked("main_guard", False):
            signals.append(
                {
                    "code": "main_guard",
                    "label": "الگوی if __name__ == '__main__'",
                    "severity": "medium",
                    "line": main_guard_line,
                }
            )
    if structured_docstring_line:
        observed.add("docstring")
        if is_checked("docstring", False):
            signals.append(
                {
                    "code": "docstring",
                    "label": "داک‌استرینگ ساختاریافته (Args/Returns/ورودی)",
                    "severity": "strong",
                    "line": structured_docstring_line,
                }
            )
    elif docstring_line:
        observed.add("docstring")
        if is_checked("docstring", False):
            signals.append(
                {
                    "code": "docstring",
                    "label": "داک‌استرینگ رسمی در کد مقدماتی",
                    "severity": "medium",
                    "line": docstring_line,
                }
            )
    if comp_count > starter_counts.get("comprehension", 0):
        observed.add("comprehension")
        if is_checked("comprehension", True):
            signals.append(
                {
                    "code": "comprehension_early",
                    "label": "استفاده از Comprehension خارج از سرفصل",
                    "severity": "medium",
                    "line": comp_line,
                }
            )
    if lambda_count > starter_counts.get("lambda", 0):
        observed.add("lambda")
        if is_checked("lambda", True):
            signals.append(
                {
                    "code": "lambda_early",
                    "label": "استفاده از lambda خارج از سرفصل",
                    "severity": "medium",
                    "line": lambda_line,
                }
            )
    if sys_stdin_line:
        observed.add("sys_stdin")
        if is_checked("sys_stdin", True):
            signals.append(
                {
                    "code": "sys_stdin",
                    "label": "استفاده مستقیم از sys.stdin",
                    "severity": "strong",
                    "line": sys_stdin_line,
                }
            )
    if try_count > starter_counts.get("try_except", 0):
        observed.add("try_except")
        if is_checked("try_except", True):
            signals.append(
                {
                    "code": "try_except_early",
                    "label": "استفاده از try/except خارج از سرفصل",
                    "severity": "medium",
                    "line": try_line,
                }
            )
    if walrus_line:
        observed.add("walrus")
        if is_checked("walrus", True):
            signals.append(
                {
                    "code": "walrus",
                    "label": "عملگر Walrus (:=)",
                    "severity": "strong",
                    "line": walrus_line,
                }
            )
    if match_line:
        observed.add("match_case")
        if is_checked("match_case", True):
            signals.append(
                {
                    "code": "match_case",
                    "label": "ساختار match/case",
                    "severity": "strong",
                    "line": match_line,
                }
            )
    if advanced_stdlib_line:
        observed.add("advanced_stdlib")
        if is_checked("advanced_stdlib", True):
            mods = ", ".join(sorted(advanced_stdlib_names))
            signals.append(
                {
                    "code": "advanced_stdlib",
                    "label": f"کتابخانه استاندارد پیشرفته ({mods})",
                    "severity": "medium",
                    "line": advanced_stdlib_line,
                }
            )
    if fstring_fmt_line:
        observed.add("fstring_format")
        if is_checked("fstring_format", True):
            signals.append(
                {
                    "code": "fstring_format",
                    "label": "قالب‌بندی پیشرفته در f-string",
                    "severity": "weak",
                    "line": fstring_fmt_line,
                }
            )
    if nested_ternary_line:
        observed.add("nested_ternary")
        if is_checked("nested_ternary", False):
            signals.append(
                {
                    "code": "nested_ternary",
                    "label": "عبارت شرطی تودرتو (Nested Ternary)",
                    "severity": "medium",
                    "line": nested_ternary_line,
                }
            )
    if star_unpack_line:
        observed.add("star_unpacking")
        if is_checked("star_unpacking", True):
            signals.append(
                {
                    "code": "star_unpacking",
                    "label": "Unpacking ستاره‌دار (*)",
                    "severity": "weak",
                    "line": star_unpack_line,
                }
            )

    explicit_syllabus_constructs: tuple[tuple[str, int, str], ...] = (
        ("for_loop", for_loop_line, "حلقه for خارج از سرفصل مجاز تمرین"),
        ("while_loop", while_loop_line, "حلقه while خارج از سرفصل مجاز تمرین"),
        ("function_def", function_def_line, "تعریف تابع (def) خارج از سرفصل مجاز تمرین"),
        ("recursion", recursion_line, "بازگشت (Recursion) خارج از سرفصل مجاز تمرین"),
        ("class_def", class_def_line, "تعریف کلاس خارج از سرفصل مجاز تمرین"),
        ("import_stmt", import_stmt_line, "ایمپورت ماژول خارج از سرفصل مجاز تمرین"),
        ("file_io", file_io_line, "کار با فایل (open) خارج از سرفصل مجاز تمرین"),
        ("list_type", list_type_line, "استفاده از لیست خارج از سرفصل مجاز تمرین"),
        ("dict_set_type", dict_set_type_line, "دیکشنری/مجموعه خارج از سرفصل مجاز تمرین"),
        ("slicing_step", slicing_step_line, "برش با گام / معکوس‌سازی خارج از سرفصل مجاز تمرین"),
    )
    for code_key, line_no, label_fa in explicit_syllabus_constructs:
        if line_no:
            observed.add(code_key)
            if code_key in disallowed and code_key not in allowed:
                signals.append(
                    {
                        "code": code_key,
                        "label": label_fa,
                        "severity": "medium",
                        "line": line_no,
                    }
                )

    # Comment-based signals strictly via tokenize.COMMENT (never inside string literals!)
    student_comments = [(t, ln) for t, ln in _extract_comments(code) if t.strip() not in starter_comments]
    en_matches = [(t, ln) for t, ln in student_comments if ENGLISH_LLM_COMMENT_RE.search(t)]
    if len(en_matches) >= 3:
        signals.append(
            {
                "code": "english_llm_comments",
                "label": f"کامنت‌های ساختاریافته انگلیسی ({len(en_matches)} مورد)",
                "severity": "medium",
                "line": en_matches[0][1],
            }
        )
    fa_matches = [(t, ln) for t, ln in student_comments if PERSIAN_LLM_COMMENT_RE.search(t)]
    if len(fa_matches) >= 3:
        signals.append(
            {
                "code": "persian_llm_comments",
                "label": f"کامنت‌های مرحله‌ای سبک LLM فارسی ({len(fa_matches)} مورد)",
                "severity": "medium",
                "line": fa_matches[0][1],
            }
        )

    # Unicode typography tells in student comments & non-starter docstrings
    unicode_hits = 0
    unicode_line = 0
    for text, ln in student_comments:
        cnt = sum(text.count(ch) for ch in LLM_UNICODE_TELLS)
        if cnt > 0:
            unicode_hits += cnt
            unicode_line = unicode_line or ln
    if unicode_hits >= 2:
        signals.append(
            {
                "code": "llm_unicode_tells",
                "label": f"کاراکترهای تایپوگرافی غیرکیبوردی در کامنت ({unicode_hits} مورد)",
                "severity": "strong",
                "line": unicode_line,
            }
        )

    return signals, sorted(observed)


_ORAL_STDLIB_MODULES = {"collections", "itertools", "re", "math", "heapq", "bisect"}


def generate_oral_defense_questions(
    code_or_files: str | list[dict[str, Any]],
    starter_codes: list[str] | None = None,
    *,
    files: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Generate up to 5 personalized Persian oral defense questions across one or multiple Python files,
    prioritizing non-starter advanced/AI constructs, with expected TA answer guides."""
    file_entries: list[tuple[str, str]] = []
    raw_files = files if files is not None else (code_or_files if isinstance(code_or_files, list) else None)
    if raw_files is not None:
        for item in raw_files:
            if isinstance(item, dict):
                fname = str(item.get("name") or "solution.py").strip() or "solution.py"
                fcode = str(item.get("code") or "")
                if fcode.strip():
                    file_entries.append((fname, fcode))
    elif isinstance(code_or_files, str):
        file_entries.append(("vscode_solution.py", code_or_files))

    if not file_entries:
        return []

    starter_lines: set[str] = set()
    for sc in starter_codes or []:
        for ln in sc.splitlines():
            st = ln.strip()
            if st:
                starter_lines.add(st)

    questions: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, int]] = set()
    max_questions = 5

    parsed_files: list[tuple[str, ast.AST, list[str]]] = []
    for fname, fcode in file_entries:
        try:
            tree = ast.parse(fcode)
            parsed_files.append((fname, tree, fcode.splitlines()))
        except SyntaxError as exc:
            err_line = getattr(exc, "lineno", None) or 1
            if (fname, err_line) not in seen_keys:
                seen_keys.add((fname, err_line))
                questions.append(
                    {
                        "file_name": fname,
                        "line": err_line,
                        "snippet": fcode.splitlines()[err_line - 1].strip() if err_line <= len(fcode.splitlines()) else "",
                        "question": f"فایل «{fname}» در خط {err_line} خطای نحوی (SyntaxError) دارد؛ توضیح بده کدام بخش مشکل دارد و چطور اصلاحش می‌کنی؟",
                        "expected_answer": "دانشجو باید محل پرانتز/دونقطه/تورفتگی اشتباه در خط مشخص‌شده را تشخیص دهد و نحو صحیح را بیان کند.",
                    }
                )

    def add_question(fname: str, lines: list[str], lineno: int, question: str, expected_answer: str) -> None:
        if len(questions) >= max_questions or lineno <= 0:
            return
        key = (fname, lineno)
        if key in seen_keys:
            return
        snip = lines[lineno - 1].strip() if 1 <= lineno <= len(lines) else ""
        if snip and snip in starter_lines:
            return
        seen_keys.add(key)
        questions.append(
            {
                "file_name": fname,
                "line": lineno,
                "snippet": snip,
                "question": question,
                "expected_answer": expected_answer,
            }
        )

    # Priority 1: Advanced / AI-indicative & algorithmic constructs across all files
    for fname, tree, lines in parsed_files:
        if len(questions) >= max_questions:
            break
        for node in ast.walk(tree):
            if len(questions) >= max_questions:
                break
            lineno = getattr(node, "lineno", 0)
            if lineno <= 0:
                continue

            # Recursion check
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                calls_self = any(
                    isinstance(sub, ast.Call)
                    and isinstance(sub.func, ast.Name)
                    and sub.func.id == node.name
                    for sub in ast.walk(node)
                )
                if calls_self:
                    add_question(
                        fname,
                        lines,
                        lineno,
                        f"در فایل «{fname}» خط {lineno} تابع «{node.name}» بازگشتی (Recursive) است؛ شرط پایه (Base Case) چیست و اگر حذف شود چه خطایی رخ می‌دهد؟",
                        "باید شرط توقف دقیق تابع را نام ببرد و توضیح دهد بدون آن RecursionError / پر شدن پشته رخ می‌دهد.",
                    )
                    continue

            # Stdlib modules (collections, itertools, re, math, heapq, bisect)
            if isinstance(node, ast.Import):
                mods = [a.name.split(".")[0] for a in node.names if a.name.split(".")[0] in _ORAL_STDLIB_MODULES]
                if mods:
                    add_question(
                        fname,
                        lines,
                        lineno,
                        f"در فایل «{fname}» خط {lineno} از ماژول «{mods[0]}» استفاده کردی؛ دقیقاً چه قابلیت آن را به‌کار بردی و بدون آن چطور می‌نوشتی؟",
                        f"باید ابزار استفاده‌شده از {mods[0]} و معادل دستی آن (مثلاً حلقه یا شرط) را توضیح دهد.",
                    )
                    continue
            elif isinstance(node, ast.ImportFrom) and node.module:
                top_mod = node.module.split(".")[0]
                if top_mod in _ORAL_STDLIB_MODULES:
                    names = ", ".join(a.name for a in node.names[:3])
                    add_question(
                        fname,
                        lines,
                        lineno,
                        f"در خط {lineno} از «{top_mod}» بخش «{names}» را import کردی؛ این ابزار دقیقاً چه مشکلی را حل می‌کند؟",
                        f"توضیح دقیق نقش {names} و نحوه پیاده‌سازی دستی آن در پایتون.",
                    )
                    continue

            if isinstance(node, (ast.ListComp, ast.DictComp, ast.SetComp, ast.GeneratorExp)):
                add_question(
                    fname,
                    lines,
                    lineno,
                    f"در خط {lineno} از Comprehension استفاده کردی؛ همین خط را با یک حلقه for معمولی بازنویسی کن و توضیح بده هر بخش آن دقیقاً چه کار می‌کند.",
                    "تبدیل صحیح ساختار به حلقه for + append/شرط if و توضیح ترتیب ارزیابی.",
                )
            elif isinstance(node, ast.Lambda):
                add_question(
                    fname,
                    lines,
                    lineno,
                    f"در خط {lineno} از تابع lambda استفاده کردی؛ ورودی و خروجی آن چیست و اگر بخواهی با def بنویسی چطور می‌شود؟",
                    "نوشتن تابع معادل با def و توضیح آرگومان‌ها و مقدار بازگشتی.",
                )
            elif isinstance(node, ast.Try):
                add_question(
                    fname,
                    lines,
                    lineno,
                    f"در خط {lineno} بلوک try/except گذاشتی؛ دقیقاً چه ورودی یا شرایطی باعث ورود به شاخه except می‌شود؟",
                    "ذکر یک ورودی مشخص که Exception می‌اندازد و علت هندل کردن آن.",
                )
            elif isinstance(node, ast.NamedExpr):
                add_question(
                    fname,
                    lines,
                    lineno,
                    f"در خط {lineno} از عملگر := استفاده کردی؛ تفاوت آن با = معمولی چیست و بدون آن چطور می‌نویسی؟",
                    "توضیح مقداردهی درون عبارت و معادل‌سازی در دو خط جدا.",
                )
            elif isinstance(node, (ast.Dict, ast.Set)):
                kind_fa = "دیکشنری (dict)" if isinstance(node, ast.Dict) else "مجموعه (set)"
                add_question(
                    fname,
                    lines,
                    lineno,
                    f"در خط {lineno} از {kind_fa} استفاده کردی؛ چرا اینجا از list استفاده نکردی و چه مزیتی برایت داشته است؟",
                    "اشاره به جستجوی سریع O(1)، جفت کلید-مقدار یا حذف خودکار تکرارها.",
                )
            elif isinstance(node, ast.If) and isinstance(node.test, ast.Compare) and isinstance(node.test.left, ast.Name) and node.test.left.id == "__name__":
                add_question(
                    fname,
                    lines,
                    lineno,
                    f"شرط if __name__ == '__main__' در خط {lineno} چه نقشی دارد و اگر حذفش کنیم در اجرای این برنامه چه تغییری ایجاد می‌شود؟",
                    "توضیح تفاوت اجرای مستقیم فایل با import شدن توسط فایل تست گریدر.",
                )
            elif isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Slice) and node.slice.step is not None:
                add_question(
                    fname,
                    lines,
                    lineno,
                    f"در خط {lineno} از Slicing با گام (step) استفاده کردی؛ روی یک مثال کوتاه توضیح بده دقیقاً چه عناصری انتخاب می‌شوند.",
                    "ردیابی گام‌به‌گام اندیس‌ها (به‌ویژه در گام منفی مثل معکوس‌کردن رشته/لیست).",
                )
            elif isinstance(node, ast.Call):
                is_sorted_key = (
                    (isinstance(node.func, ast.Name) and node.func.id == "sorted")
                    or (isinstance(node.func, ast.Attribute) and node.func.attr == "sort")
                ) and any(kw.arg == "key" for kw in node.keywords)
                if is_sorted_key:
                    add_question(
                        fname,
                        lines,
                        lineno,
                        f"در خط {lineno} مرتب‌سازی با پارامتر key انجام دادی؛ معیار مقایسه عناصر چیست و خروجی روی دو نمونه ورودی چطور مرتب می‌شود؟",
                        "توضیح تابعی که به key داده شده و ترتیب صعودی/نزولی عناصر پس از مرتب‌سازی.",
                    )
                elif isinstance(node.func, ast.Name) and node.func.id in ("zip", "enumerate", "any", "all"):
                    fn_name = node.func.id
                    add_question(
                        fname,
                        lines,
                        lineno,
                        f"در خط {lineno} از تابع «{fn_name}» استفاده کردی؛ روی یک مثال کوچک دقیقاً چه خروجی/رفتاری تولید می‌کند؟",
                        f"توضیح عملکرد {fn_name} (جفت‌سازی / اندیس‌دهی / ارزیابی کوتاه‌مدار بولی).",
                    )

    # Priority 2: Core student AST logic across all files
    for fname, tree, lines in parsed_files:
        if len(questions) >= max_questions:
            break
        for node in ast.walk(tree):
            if len(questions) >= max_questions:
                break
            lineno = getattr(node, "lineno", 0)
            if lineno <= 0:
                continue
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name):
                if node.func.id == "print" and any(kw.arg == "sep" for kw in node.keywords):
                    add_question(
                        fname,
                        lines,
                        lineno,
                        f"در خط {lineno} چرا از پارامتر sep در print استفاده کردی؟ اگر sep را حذف کنی خروجی دقیقاً چه فرقی می‌کند؟",
                        "پیش‌فرض sep فاصله (' ') است و حذف آن باعث چاپ فاصله به‌جای جداکننده فعلی می‌شود.",
                    )
                elif node.func.id in ("float", "int") and node.args and isinstance(node.args[0], ast.Call):
                    if isinstance(node.args[0].func, ast.Name) and node.args[0].func.id == "input":
                        other = "int" if node.func.id == "float" else "float"
                        add_question(
                            fname,
                            lines,
                            lineno,
                            f"در خط {lineno} چرا ورودی را به {node.func.id} تبدیل کردی؟ اگر به جای آن {other} می‌گذاشتی روی چه ورودی‌هایی خطا یا خروجی اشتباه می‌داد؟",
                            "تفاوت اعداد صحیح و اعشاری (مثلاً ورود '3.5' به int باعث ValueError می‌شود).",
                        )
            elif isinstance(node, ast.If):
                add_question(
                    fname,
                    lines,
                    lineno,
                    f"شرط خط {lineno} چه زمانی True و چه زمانی False می‌شود؟ یک ورودی مثال بزن که وارد شاخه مقابل (elif/else) شود.",
                    "ارائه یک مقدار مرزی/مشخص که شرط را False کند و مسیر جایگزین را نشان دهد.",
                )
            elif isinstance(node, ast.Assign) and isinstance(node.value, ast.BinOp):
                if node.targets and isinstance(node.targets[0], ast.Name):
                    var_name = node.targets[0].id
                    add_question(
                        fname,
                        lines,
                        lineno,
                        f"در خط {lineno} مقدار متغیر «{var_name}» دقیقاً چطور محاسبه می‌شود و اگر ترتیب این خط با خط بعدی عوض شود چه اتفاقی می‌افتد؟",
                        "ردیابی مقدار متغیر قبل و بعد از این خط و توضیح وابستگی ترتیبی دستورات.",
                    )
            elif isinstance(node, (ast.For, ast.While)):
                add_question(
                    fname,
                    lines,
                    lineno,
                    f"حلقه در خط {lineno} دقیقاً چند بار تکرار می‌شود و شرط توقف آن چیست؟",
                    "بیان تعداد تکرار یا شرط پایان و توضیح چگونگی تغییر متغیر کنترل حلقه.",
                )

    # Priority 3: Smart non-import / non-comment fallback if fewer than 3 questions found
    if len(questions) < 3:
        for fname, _tree, lines in parsed_files:
            if len(questions) >= 3:
                break
            meaningful_line = 1
            for idx, raw_line in enumerate(lines, start=1):
                st = raw_line.strip()
                if not st or st.startswith("#") or st.startswith("import ") or st.startswith("from "):
                    continue
                if st.startswith('"""') or st.startswith("'''"):
                    continue
                if st in starter_lines:
                    continue
                meaningful_line = idx
                break
            add_question(
                fname,
                lines,
                meaningful_line,
                f"در فایل «{fname}» (شروع از خط {meaningful_line})، اگر ورودی صفر، منفی یا حالت مرزی به برنامه بدهیم خروجی دقیق خط‌به‌خط چه خواهد بود؟",
                "دانشجو باید برنامه را روی یک ورودی مرزی به‌صورت ذهنی/دستی ردیابی کند.",
            )

    return questions[:max_questions]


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


COMMON_PRESERVED_VAR_STOPLIST = frozenset(
    {
        "result",
        "answer",
        "output",
        "number",
        "string",
        "length",
        "letter",
        "amount",
        "status",
        "format",
        "values",
        "total",
        "count",
        "index",
        "value",
        "input",
        "phone",
        "email",
        "score",
        "grade",
        "first",
        "second",
        "middle",
        "valid",
        "invalid",
        "python",
        "solution",
    }
)


def _walk_stmt_skeleton_and_vars(node: ast.AST, skel: list[str], vars_out: list[str]) -> None:
    if isinstance(node, ast.Name):
        if node.id in BUILTINS_KEEP or node.id in {"True", "False", "None"}:
            skel.append(f"B:{node.id}")
        else:
            skel.append("V")
            vars_out.append(node.id)
        return
    if isinstance(node, ast.arg):
        skel.append("ARG")
        vars_out.append(node.arg)
        return
    if isinstance(node, ast.Attribute):
        skel.append("Attr(")
        _walk_stmt_skeleton_and_vars(node.value, skel, vars_out)
        skel.append(f".{node.attr})")
        return
    if isinstance(node, ast.Call):
        skel.append("Call(")
        if isinstance(node.func, ast.Name) and node.func.id in BUILTINS_KEEP:
            skel.append(f"BFN:{node.func.id}")
        else:
            _walk_stmt_skeleton_and_vars(node.func, skel, vars_out)
        for arg in node.args:
            _walk_stmt_skeleton_and_vars(arg, skel, vars_out)
        for kw in node.keywords:
            skel.append(f"KW:{kw.arg}")
            _walk_stmt_skeleton_and_vars(kw.value, skel, vars_out)
        skel.append(")")
        return
    if isinstance(node, ast.Constant):
        if isinstance(node.value, bool):
            skel.append(f"BOOL:{node.value}")
        elif isinstance(node.value, (int, float)):
            skel.append(f"NUM:{node.value}" if node.value in (-1, 0, 1, 2) else "NUM")
        elif isinstance(node.value, str):
            skel.append(f"STR:{node.value}" if len(node.value) <= 3 else "STR")
        else:
            skel.append("CONST")
        return

    skel.append(type(node).__name__)
    for field, value in ast.iter_fields(node):
        if field in ("body", "orelse", "finalbody", "handlers", "ctx", "type_ignores"):
            continue
        if isinstance(value, ast.AST):
            _walk_stmt_skeleton_and_vars(value, skel, vars_out)
        elif isinstance(value, list):
            for item in value:
                if isinstance(item, ast.AST):
                    _walk_stmt_skeleton_and_vars(item, skel, vars_out)


def _flatten_ast_statements(tree: ast.AST, limit: int = 250) -> list[tuple[str, list[str]]]:
    items: list[tuple[str, list[str]]] = []

    def visit_block(stmts: list[ast.stmt]) -> None:
        for st in stmts:
            if len(items) >= limit:
                return
            skel: list[str] = []
            vars_out: list[str] = []
            _walk_stmt_skeleton_and_vars(st, skel, vars_out)
            items.append(("".join(skel), vars_out))
            for attr in ("body", "orelse", "finalbody"):
                child = getattr(st, attr, None)
                if isinstance(child, list) and child and isinstance(child[0], ast.stmt):
                    visit_block(child)
            handlers = getattr(st, "handlers", None)
            if isinstance(handlers, list):
                for h in handlers:
                    if isinstance(h, ast.ExceptHandler):
                        visit_block(h.body)

    if isinstance(tree, ast.Module):
        visit_block(tree.body)
    return items


def _extract_code_fossils(tree: ast.AST) -> dict[str, str]:
    fossils: dict[str, str] = {}
    if not isinstance(tree, ast.Module):
        return fossils

    # 1. Early dummy scalar/empty-string initializations later overwritten inside if-branches
    early_dummies: set[str] = set()
    find_vars: set[str] = set()
    for st in tree.body[:12]:
        if isinstance(st, ast.Assign) and len(st.targets) == 1 and isinstance(st.targets[0], ast.Name):
            tgt = st.targets[0].id
            if isinstance(st.value, ast.Constant) and st.value.value in ("", 0, None):
                early_dummies.add(tgt)
            if (
                isinstance(st.value, ast.Call)
                and isinstance(st.value.func, ast.Attribute)
                and st.value.func.attr == "find"
            ):
                find_vars.add(tgt)
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Assign)
            and len(node.targets) == 1
            and isinstance(node.targets[0], ast.Name)
            and isinstance(node.value, ast.Call)
            and isinstance(node.value.func, ast.Attribute)
            and node.value.func.attr == "find"
        ):
            find_vars.add(node.targets[0].id)

    reassigned_in_if: set[str] = set()
    if len(early_dummies) >= 2:
        for st in tree.body:
            if isinstance(st, ast.If):
                for subnode in ast.walk(st):
                    if (
                        isinstance(subnode, ast.Assign)
                        and len(subnode.targets) == 1
                        and isinstance(subnode.targets[0], ast.Name)
                        and subnode.targets[0].id in early_dummies
                    ):
                        reassigned_in_if.add(subnode.targets[0].id)
        if len(reassigned_in_if) >= 2:
            fossils["early_dummy_inits"] = "مقداردهی اولیه متغیرهای خالی/صفر پیش از شرط‌ها"

    # 2. Redundant empty-string check alongside len(var) > N in the same boolean expression
    # 3. Boolean sum of >= 3 `!= -1` comparisons
    # 4. max(...) on >= 3 `.find(...)` variables
    # 5. .removeprefix(...).isdigit()
    for node in ast.walk(tree):
        if isinstance(node, ast.BoolOp):
            empty_vars: set[str] = set()
            len_vars: set[str] = set()
            for val in node.values:
                if (
                    isinstance(val, ast.Compare)
                    and len(val.ops) == 1
                    and len(val.comparators) == 1
                    and isinstance(val.ops[0], (ast.Eq, ast.NotEq))
                    and isinstance(val.left, ast.Name)
                    and isinstance(val.comparators[0], ast.Constant)
                    and val.comparators[0].value == ""
                ):
                    empty_vars.add(val.left.id)
                elif (
                    isinstance(val, ast.Compare)
                    and len(val.ops) == 1
                    and len(val.comparators) == 1
                    and isinstance(val.left, ast.Call)
                    and isinstance(val.left.func, ast.Name)
                    and val.left.func.id == "len"
                    and len(val.left.args) == 1
                    and isinstance(val.left.args[0], ast.Name)
                    and isinstance(val.comparators[0], ast.Constant)
                    and isinstance(val.comparators[0].value, int)
                    and val.comparators[0].value >= 1
                ):
                    len_vars.add(val.left.args[0].id)
            if empty_vars & len_vars:
                fossils["redundant_empty_with_len"] = "شرط زاید بررسی رشته خالی هم‌زمان با len(s) > N"

        if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
            # Flatten Add chain
            terms: list[ast.AST] = []
            stack: list[ast.AST] = [node]
            while stack:
                cur = stack.pop()
                if isinstance(cur, ast.BinOp) and isinstance(cur.op, ast.Add):
                    stack.append(cur.left)
                    stack.append(cur.right)
                else:
                    terms.append(cur)
            find_cmps = sum(
                1
                for t in terms
                if isinstance(t, ast.Compare)
                and len(t.ops) == 1
                and isinstance(t.ops[0], (ast.NotEq, ast.GtE))
                and len(t.comparators) == 1
                and isinstance(t.comparators[0], ast.UnaryOp)
                and isinstance(t.comparators[0].op, ast.USub)
            )
            if find_cmps >= 3:
                fossils["bool_sum_find_count"] = "الگوی خاص شمارش بولی با جمع چند مقایسه != -1"

        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Name)
            and node.func.id == "max"
            and len(node.args) >= 3
        ):
            find_arg_cnt = sum(
                1 for a in node.args if isinstance(a, ast.Name) and a.id in find_vars
            )
            if find_arg_cnt >= 3:
                fossils["max_of_finds"] = "یافتن جایگاه با max(...) روی چند خروجی find"

        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "isdigit"
            and isinstance(node.func.value, ast.Call)
            and isinstance(node.func.value.func, ast.Attribute)
            and node.func.value.func.attr == "removeprefix"
        ):
            fossils["removeprefix_isdigit"] = "اعتبارسنجی عدد منفی با ترکیب removeprefix().isdigit()"

    return fossils


def _analyze_pair_rename_and_fossils(code_a: str, code_b: str) -> dict[str, Any] | None:
    try:
        tree_a = ast.parse(code_a)
        tree_b = ast.parse(code_b)
    except SyntaxError:
        return None

    seq_a = _flatten_ast_statements(tree_a)
    seq_b = _flatten_ast_statements(tree_b)
    if len(seq_a) < 3 or len(seq_b) < 3:
        return None

    skels_a = [s[0] for s in seq_a]
    skels_b = [s[0] for s in seq_b]
    sm = difflib.SequenceMatcher(None, skels_a, skels_b, autojunk=False)

    pair_counts: Counter[tuple[str, str]] = Counter()
    aligned_stmts = 0
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag != "equal":
            continue
        for offset in range(i2 - i1):
            va_list = seq_a[i1 + offset][1]
            vb_list = seq_b[j1 + offset][1]
            if len(va_list) != len(vb_list):
                continue
            aligned_stmts += 1
            for va, vb in zip(va_list, vb_list):
                pair_counts[(va, vb)] += 1

    if aligned_stmts == 0 or sum(pair_counts.values()) < 4:
        return None

    # Determine dominant forward (va -> vb) and reverse (vb -> va) bijective mappings
    by_a: dict[str, Counter[str]] = defaultdict(Counter)
    by_b: dict[str, Counter[str]] = defaultdict(Counter)
    for (va, vb), cnt in pair_counts.items():
        by_a[va][vb] += cnt
        by_b[vb][va] += cnt

    best_target_for_a = {va: ctr.most_common(1)[0][0] for va, ctr in by_a.items()}
    best_source_for_b = {vb: ctr.most_common(1)[0][0] for vb, ctr in by_b.items()}

    total_occ = sum(pair_counts.values())
    bijective_occ = 0
    for (va, vb), cnt in pair_counts.items():
        if best_target_for_a.get(va) == vb and best_source_for_b.get(vb) == va:
            bijective_occ += cnt

    bijection_consistency = round(bijective_occ / total_occ, 3) if total_occ > 0 else 0.0

    # Extract bijective renamed pairs sorted by frequency, plus preserved rare identifiers
    rename_pairs: list[tuple[int, str, str]] = []
    preserved_rare: list[tuple[int, str]] = []
    for va, vb in ((va, best_target_for_a[va]) for va in best_target_for_a):
        if best_source_for_b.get(vb) != va:
            continue
        cnt = pair_counts[(va, vb)]
        if va != vb:
            rename_pairs.append((cnt, va, vb))
        elif len(va) >= 6 and va.lower() not in COMMON_PRESERVED_VAR_STOPLIST:
            preserved_rare.append((cnt, va))

    rename_pairs.sort(key=lambda t: (-t[0], t[1]))
    preserved_rare.sort(key=lambda t: (-t[0], t[1]))

    fossils_a = _extract_code_fossils(tree_a)
    fossils_b = _extract_code_fossils(tree_b)
    shared_fossil_keys = [k for k in fossils_a if k in fossils_b]
    fossil_labels_fa = [fossils_a[k] for k in shared_fossil_keys]

    if len(rename_pairs) == 0 and len(fossil_labels_fa) == 0:
        return None

    return {
        "bijection_consistency": bijection_consistency,
        "aligned_stmts": aligned_stmts,
        "renamed_var_count": len(rename_pairs),
        "rename_map_sample": [[va, vb] for _, va, vb in rename_pairs[:8]],
        "preserved_rare_vars": [va for _, va in preserved_rare[:5]],
        "shared_fossil_count": len(fossil_labels_fa),
        "fossil_labels_fa": fossil_labels_fa[:5],
    }


def _canonical_pair_key(a: str, b: str) -> str:
    if _canonical_user_key(a) <= _canonical_user_key(b):
        return f"{a}:{b}"
    return f"{b}:{a}"


def _extract_submission_files(sub: dict[str, Any]) -> list[dict[str, str]]:
    raw_files = sub.get("files")
    if isinstance(raw_files, list) and len(raw_files) > 0:
        out: list[dict[str, str]] = []
        for f in raw_files:
            name = str(f.get("name") or "solution.py")
            code = str(f.get("code") or "")
            if code.strip():
                out.append({"name": name, "code": code})
        if out:
            return out
    code = str(sub.get("code") or "")
    return [{"name": str(sub.get("file_name") or "vscode_solution.py"), "code": code}]


def _winnow_multi_file(
    files: list[dict[str, str]],
    starter_kgrams: set[str],
    k: int = 5,
    window: int = 4,
    normalize_obfuscation: bool = True,
) -> tuple[dict[str, dict[str, set[int]]], int, str]:
    """Winnow each file independently so k-grams never cross file boundaries.
    Returns (fp_hash -> {file_name -> set(lines)}, total_tokens, exact_norm_hash)."""
    fps_by_hash: dict[str, dict[str, set[int]]] = defaultdict(lambda: defaultdict(set))
    total_tokens = 0
    file_sigs: list[str] = []

    for f in files:
        fname = f["name"]
        segs = _ast_token_segments(f["code"], normalize_obfuscation=normalize_obfuscation)
        for seg in segs:
            total_tokens += len(seg)
        if segs:
            flat_seg = [t for seg in segs for t in seg]
            file_sigs.append(_canonical_token_stream_signature(flat_seg))
        file_fps = _winnow_segments(segs, k=k, window=window, excluded_hashes=starter_kgrams)
        for h, lns in file_fps.items():
            fps_by_hash[h][fname].update(lns)

    file_sigs.sort()
    exact_norm_hash = (
        hashlib.blake2b("|".join(file_sigs).encode("utf-8"), digest_size=8).hexdigest()
        if file_sigs
        else ""
    )
    return {h: dict(fmap) for h, fmap in fps_by_hash.items()}, total_tokens, exact_norm_hash


def _bottom_k_set(keys: set[str], k: int = ARCHIVE_BOTTOM_K) -> set[str]:
    if len(keys) <= k:
        return keys
    return set(sorted(keys)[:k])


def compute_reference_diff(payload: dict[str, Any]) -> dict[str, Any]:
    """Compare a single student submission against reference solutions and AI canaries,
    returning exact AST matched lines and unusual identifier overlap for each reference."""
    normalize_obfuscation = bool(payload.get("normalize_obfuscation", True))
    starter_codes = [str(s) for s in (payload.get("starter_codes") or []) if str(s).strip()]
    starter_kgrams: set[str] = set()
    for sc in starter_codes:
        starter_kgrams.update(
            _extract_all_kgram_hashes(_ast_token_segments(sc, normalize_obfuscation=normalize_obfuscation))
        )
    starter_profile = _extract_starter_profile(starter_codes)
    starter_vars: set[str] = starter_profile["var_names"]

    student_files = _extract_submission_files(payload)
    primary_name = student_files[0]["name"] if student_files else "vscode_solution.py"
    stu_fps, stu_tokens, _ = _winnow_multi_file(
        student_files, starter_kgrams, normalize_obfuscation=normalize_obfuscation
    )
    stu_keys = set(stu_fps.keys())
    stu_combined_code = "\n".join(f["code"] for f in student_files)
    stu_ids = _extract_unusual_identifiers(stu_combined_code, starter_vars)

    results: list[dict[str, Any]] = []
    for ref in payload.get("references") or []:
        ref_code = str(ref.get("code") or "")
        ref_segs = _ast_token_segments(ref_code, normalize_obfuscation=normalize_obfuscation)
        ref_fps = _winnow_segments(ref_segs, excluded_hashes=starter_kgrams)
        ref_keys = set(ref_fps.keys())
        min_sh = min(4, max(3, len(ref_keys))) if ref_keys else 3
        j, c, shared = _fp_similarity(
            stu_keys,
            ref_keys,
            min_shared_fps=min_sh,
            min_containment_len_ratio=0.35,
            large_block_fps=8,
        )
        inter = stu_keys & ref_keys
        stu_by_file: dict[str, set[int]] = defaultdict(set)
        for h in inter:
            for fname, lns in stu_fps[h].items():
                stu_by_file[fname].update(lns)
        ref_lines = sorted({ln for h in inter for ln in ref_fps[h]})
        primary_stu_lines = sorted(stu_by_file.get(primary_name, set()))
        ref_ids = _extract_unusual_identifiers(ref_code, starter_vars)
        id_j, shared_ids = _identifier_jaccard(stu_ids, ref_ids, min_shared=3)

        results.append(
            {
                "file_name": str(ref.get("file_name") or ""),
                "ast_similarity": round(j * 100, 1) if stu_tokens >= 8 else 0.0,
                "containment": round(c * 100, 1) if stu_tokens >= 8 else 0.0,
                "shared_fp_count": shared,
                "identifier_jaccard": round(id_j * 100, 1),
                "shared_identifiers": shared_ids[:15],
                "matched_lines": {
                    "student": primary_stu_lines,
                    "reference": ref_lines,
                    "by_file": {fn: sorted(lns) for fn, lns in stu_by_file.items()},
                },
            }
        )
    return {"references": results}


def analyze(payload: dict[str, Any]) -> dict[str, Any]:
    threshold = float(payload.get("threshold", 0.75))
    max_df_ratio = float(payload.get("max_df_ratio", 0.45))
    min_df_cohort = int(payload.get("min_df_cohort", 6))
    min_ast_tokens = int(payload.get("min_ast_tokens", 12))
    min_distinct_fps = int(payload.get("min_distinct_fps", 3))
    min_shared_fps = int(payload.get("min_shared_fps", 4))
    min_containment_len_ratio = float(payload.get("min_containment_len_ratio", 0.35))
    large_block_fps = int(payload.get("large_block_fps", 8))
    normalize_obfuscation = bool(payload.get("normalize_obfuscation", True))
    module_name = payload.get("module_name")
    module_number = payload.get("module_number")
    is_early = _resolve_is_early(
        str(module_name) if module_name is not None else None,
        int(module_number) if module_number is not None else None,
    )
    allowed_constructs = {str(c) for c in (payload.get("allowed_constructs") or []) if c}
    disallowed_constructs = {str(c) for c in (payload.get("disallowed_constructs") or []) if c}
    raw_q_overrides = payload.get("question_construct_overrides") or {}
    question_construct_overrides = raw_q_overrides if isinstance(raw_q_overrides, dict) else {}

    all_pairs: list[dict[str, Any]] = []
    all_ai_signals: dict[str, dict[str, list[dict[str, Any]]]] = {}
    all_stylometry: dict[str, dict[str, dict[str, Any]]] = {}
    all_canary_sims: dict[str, dict[str, dict[str, Any]]] = {}
    all_strategies: dict[str, list[dict[str, Any]]] = {}
    all_submission_fps: dict[str, dict[str, dict[str, Any]]] = {}
    all_cross_term_matches: dict[str, dict[str, dict[str, Any]]] = {}
    mass_convergence_alerts: list[dict[str, Any]] = []
    dropped_common_fps_total = 0
    skipped_short_submissions_total = 0
    suppressed_pairs_total = 0

    for q in payload.get("questions", []):
        qid = str(q["question_id"])
        starter_codes: list[str] = []
        if str(q.get("starter_code") or "").strip():
            starter_codes.append(str(q["starter_code"]))
        for sc in q.get("starter_codes") or []:
            if str(sc).strip():
                starter_codes.append(str(sc))

        # Extract EVERY raw starter k-gram hash (zero boundary leak!)
        starter_kgrams: set[str] = set()
        for sc in starter_codes:
            starter_kgrams.update(
                _extract_all_kgram_hashes(_ast_token_segments(sc, normalize_obfuscation=normalize_obfuscation))
            )
        starter_profile = _extract_starter_profile(starter_codes)
        starter_vars: set[str] = starter_profile["var_names"]

        # Reference solutions (supports single solution_code + list of reference_solutions)
        ref_solutions: list[tuple[str, set[str], set[str]]] = []
        if str(q.get("solution_code") or "").strip():
            sc_text = str(q["solution_code"])
            s_fps = set(
                _winnow_segments(
                    _ast_token_segments(sc_text, normalize_obfuscation=normalize_obfuscation),
                    excluded_hashes=starter_kgrams,
                ).keys()
            )
            ref_solutions.append(("solution.py", s_fps, _extract_unusual_identifiers(sc_text, starter_vars)))
        for item in q.get("solution_codes") or []:
            if isinstance(item, dict):
                lbl = str(item.get("label") or "solution.py")
                txt = str(item.get("code") or "")
            else:
                lbl = "solution.py"
                txt = str(item or "")
            if txt.strip():
                s_fps = set(
                    _winnow_segments(
                        _ast_token_segments(txt, normalize_obfuscation=normalize_obfuscation),
                        excluded_hashes=starter_kgrams,
                    ).keys()
                )
                ref_solutions.append((lbl, s_fps, _extract_unusual_identifiers(txt, starter_vars)))

        # AI canaries (supports list of strings or list of {label, code})
        ai_canaries: list[tuple[str, set[str], set[str]]] = []
        for idx_c, item in enumerate(q.get("ai_canary_codes") or []):
            if isinstance(item, dict):
                lbl = str(item.get("label") or f"canary_{idx_c + 1}.py")
                txt = str(item.get("code") or "")
            else:
                lbl = f"canary_{idx_c + 1}.py"
                txt = str(item or "")
            if txt.strip():
                c_fps = set(
                    _winnow_segments(
                        _ast_token_segments(txt, normalize_obfuscation=normalize_obfuscation),
                        excluded_hashes=starter_kgrams,
                    ).keys()
                )
                ai_canaries.append((lbl, c_fps, _extract_unusual_identifiers(txt, starter_vars)))

        excluded_pair_set: set[str] = {str(k) for k in (q.get("excluded_pairs") or []) if k}

        q_ai: dict[str, list[dict[str, Any]]] = {}
        q_style: dict[str, dict[str, Any]] = {}
        q_canary: dict[str, dict[str, Any]] = {}
        q_sub_fps: dict[str, dict[str, Any]] = {}
        q_cross_term: dict[str, dict[str, Any]] = {}

        # Build Inverted Index over cross-term archived submissions
        archived_entries: list[tuple[set[str], int, dict[str, Any]]] = []
        archive_inverted: dict[str, list[int]] = defaultdict(list)
        for arch in q.get("archived_submissions") or []:
            arch_fps = {str(h) for h in (arch.get("fp_hashes") or []) if h} - starter_kgrams
            if len(arch_fps) >= min_distinct_fps:
                arch_idx = len(archived_entries)
                arch_total = int(arch.get("fp_count") or len(arch_fps))
                archived_entries.append((arch_fps, arch_total, arch))
                for h in arch_fps:
                    archive_inverted[h].append(arch_idx)

        strategy_counter: Counter[str] = Counter()
        passing_count = 0
        prepared: list[dict[str, Any]] = []
        error_doc_freq: Counter[str] = Counter()

        for sub in q.get("submissions", []):
            uid = str(sub["user_id"])
            user_uid_str = str(sub.get("uid") or "").strip().lower()
            files = _extract_submission_files(sub)
            primary_file_name = files[0]["name"] if files else "vscode_solution.py"
            primary_file_code = files[0]["code"] if files else ""
            combined_code = "\n\n".join(f["code"] for f in files)
            score = sub.get("score") or 0

            q_override = question_construct_overrides.get(qid)
            q_allow_extra = (
                {str(c) for c in (q_override.get("allowed") or []) if c}
                if isinstance(q_override, dict)
                else set()
            )
            q_disallow_extra = (
                {str(c) for c in (q_override.get("disallowed") or []) if c}
                if isinstance(q_override, dict)
                else set()
            )
            effective_allowed = (allowed_constructs | q_allow_extra) - q_disallow_extra
            effective_disallowed = (
                (disallowed_constructs - q_allow_extra) | q_disallow_extra
            )

            ai_sigs, observed_constructs = _detect_ai_signals(
                combined_code,
                is_early=is_early,
                starter_profile=starter_profile,
                allowed_constructs=effective_allowed,
                disallowed_constructs=effective_disallowed,
            )
            q_ai[uid] = ai_sigs
            q_style[uid] = _extract_stylometry(
                combined_code,
                starter_profile=starter_profile,
                construct_codes=observed_constructs,
            )

            if score >= 1:
                passing_count += 1
                strategy_counter[_classify_strategy(combined_code)] += 1

            fps_by_hash, token_count, exact_norm_hash = _winnow_multi_file(
                files,
                starter_kgrams,
                normalize_obfuscation=normalize_obfuscation,
            )
            fp_keys = set(fps_by_hash.keys())
            stu_ids = _extract_unusual_identifiers(combined_code, starter_vars)

            if token_count >= min_ast_tokens and len(fp_keys) >= min_distinct_fps:
                capped_fps = sorted(fp_keys)[:ARCHIVE_BOTTOM_K]
                q_sub_fps[uid] = {"hashes": capped_fps, "fp_count": len(fp_keys)}

                # Cross-semester / cross-section archive comparison via Inverted Index
                if archived_entries:
                    stu_arch_keys = _bottom_k_set(fp_keys, ARCHIVE_BOTTOM_K)
                    cand_counts: Counter[int] = Counter()
                    for h in stu_arch_keys:
                        for arch_idx in archive_inverted.get(h, ()):
                            cand_counts[arch_idx] += 1

                    best_arch_sim = 0.0
                    best_arch_meta: dict[str, Any] | None = None
                    for arch_idx, shared_cnt in cand_counts.items():
                        if shared_cnt < min_shared_fps:
                            continue
                        arch_fps, arch_total, arch_meta = archived_entries[arch_idx]
                        # Symmetric bottom-k comparison when either side was capped
                        cmp_stu = (
                            stu_arch_keys
                            if (len(fp_keys) > ARCHIVE_BOTTOM_K or arch_total > ARCHIVE_BOTTOM_K)
                            else fp_keys
                        )
                        aj, ac, _ = _fp_similarity(
                            cmp_stu,
                            arch_fps,
                            min_shared_fps=min_shared_fps,
                            min_containment_len_ratio=min_containment_len_ratio,
                            large_block_fps=large_block_fps,
                        )
                        sim_val = max(aj, ac)
                        if sim_val > best_arch_sim:
                            best_arch_sim = sim_val
                            best_arch_meta = arch_meta

                    if best_arch_meta is not None and best_arch_sim >= threshold:
                        arch_user_id = str(best_arch_meta.get("user_id") or "")
                        arch_uid = str(best_arch_meta.get("uid") or "").strip().lower()
                        is_self = (bool(arch_user_id) and arch_user_id == uid) or (
                            bool(user_uid_str) and bool(arch_uid) and arch_uid == user_uid_str
                        )
                        q_cross_term[uid] = {
                            "similarity": round(best_arch_sim * 100, 1),
                            "course_instance_name": str(best_arch_meta.get("course_instance_name") or ""),
                            "assessment_tid": str(best_arch_meta.get("assessment_tid") or ""),
                            "uid": str(best_arch_meta.get("uid") or ""),
                            "is_self_match": is_self,
                        }

            # Compare against reference solutions & AI canaries BEFORE class Max-DF drop
            best_sol = 0.0
            best_sol_id_j = 0.0
            if token_count >= min_ast_tokens and len(fp_keys) >= min_distinct_fps:
                for _, sfps, sids in ref_solutions:
                    min_sh = min(min_shared_fps, max(3, len(sfps))) if sfps else min_shared_fps
                    sj, sc_val, _ = _fp_similarity(
                        fp_keys,
                        sfps,
                        min_shared_fps=min_sh,
                        min_containment_len_ratio=min_containment_len_ratio,
                        large_block_fps=large_block_fps,
                    )
                    best_sol = max(best_sol, sj, sc_val)
                    id_j, _ = _identifier_jaccard(stu_ids, sids, min_shared=3)
                    best_sol_id_j = max(best_sol_id_j, id_j)

            best_canary = 0.0
            best_canary_name: str | None = None
            best_canary_id_j = 0.0
            if token_count >= min_ast_tokens and len(fp_keys) >= min_distinct_fps:
                for clbl, cfps, cids in ai_canaries:
                    min_sh = min(min_shared_fps, max(3, len(cfps))) if cfps else min_shared_fps
                    cj, cc, _ = _fp_similarity(
                        fp_keys,
                        cfps,
                        min_shared_fps=min_sh,
                        min_containment_len_ratio=min_containment_len_ratio,
                        large_block_fps=large_block_fps,
                    )
                    c_sim = max(cj, cc)
                    if c_sim > best_canary:
                        best_canary = c_sim
                        best_canary_name = clbl
                    id_j, _ = _identifier_jaccard(stu_ids, cids, min_shared=3)
                    if id_j > best_canary_id_j:
                        best_canary_id_j = id_j
                        if best_canary_name is None and id_j >= 0.65:
                            best_canary_name = clbl

            q_canary[uid] = {
                "solution_similarity": round(best_sol * 100, 1),
                "ai_canary_similarity": round(best_canary * 100, 1),
                "matched_canary_name": best_canary_name if (best_canary >= 0.5 or best_canary_id_j >= 0.65) else None,
                "solution_id_jaccard": round(best_sol_id_j * 100, 1),
                "canary_id_jaccard": round(best_canary_id_j * 100, 1),
            }

            if token_count < min_ast_tokens or len(fp_keys) < min_distinct_fps:
                skipped_short_submissions_total += 1
                continue

            err_hashes = {str(h) for h in (sub.get("failed_error_hashes") or []) if h}
            for eh in err_hashes:
                error_doc_freq[eh] += 1

            prepared.append(
                {
                    "user_id": uid,
                    "submission_id": str(sub["submission_id"]),
                    "submitted_at_ts": sub.get("submitted_at_ts"),
                    "first_best_ts": sub.get("first_best_submitted_at_ts") or sub.get("submitted_at_ts"),
                    "primary_file": primary_file_name,
                    "primary_code": primary_file_code,
                    "token_count": token_count,
                    "exact_norm_hash": exact_norm_hash,
                    "fps": fps_by_hash,
                    "fp_keys": fp_keys,
                    "failed_error_hashes": err_hashes,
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

        # MOSS-style Max-DF boilerplate filtering & smooth IDF weighting + Mass Convergence check
        n_docs = len(prepared)
        doc_freq: Counter[str] = Counter()
        exact_groups: Counter[str] = Counter()
        for item in prepared:
            if item["exact_norm_hash"]:
                exact_groups[item["exact_norm_hash"]] += 1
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

        # Filter common class error hashes (>20% of cohort and >=4 students)
        common_error_hashes: set[str] = set()
        if n_docs >= min_df_cohort:
            err_cap = max(4, math.ceil(0.20 * n_docs))
            for eh, df in error_doc_freq.items():
                if df >= err_cap:
                    common_error_hashes.add(eh)

        filtered_prepared: list[dict[str, Any]] = []
        depleted_after_df = 0
        for item in prepared:
            if dropped_fps:
                kept_fps = {h: fmap for h, fmap in item["fps"].items() if h not in dropped_fps}
                kept_keys = set(kept_fps.keys())
            else:
                kept_fps = item["fps"]
                kept_keys = item["fp_keys"]
            if len(kept_keys) < min_distinct_fps:
                depleted_after_df += 1
                continue
            filtered_errs = item["failed_error_hashes"] - common_error_hashes
            filtered_prepared.append(
                {**item, "fps": kept_fps, "fp_keys": kept_keys, "failed_error_hashes": filtered_errs}
            )

        # Mass Convergence Alert (only for non-trivial problems with median AST tokens >= 30)
        if n_docs >= min_df_cohort:
            tok_counts = sorted(item["token_count"] for item in prepared)
            median_tokens = tok_counts[len(tok_counts) // 2]
            largest_identical = exact_groups.most_common(1)[0][1] if exact_groups else 0
            converged_pct = round((depleted_after_df / n_docs) * 100)
            if median_tokens >= 30 and (
                converged_pct >= 40 or largest_identical >= max(5, math.ceil(0.35 * n_docs))
            ):
                mass_convergence_alerts.append(
                    {
                        "question_id": qid,
                        "converged_count": max(depleted_after_df, largest_identical),
                        "total_count": n_docs,
                        "converged_pct": max(converged_pct, round((largest_identical / n_docs) * 100)),
                        "dropped_fp_count": len(dropped_fps),
                        "median_ast_tokens": median_tokens,
                        "largest_identical_group": largest_identical,
                    }
                )

        # Inverted Index candidate generation for O(N * avg_postings) exact similarity
        posting_list: dict[str, list[int]] = defaultdict(list)
        for idx, item in enumerate(filtered_prepared):
            for h in item["fp_keys"]:
                posting_list[h].append(idx)

        uf = UnionFind()
        q_pairs: list[dict[str, Any]] = []

        for i, a in enumerate(filtered_prepared):
            cand_shared: Counter[int] = Counter()
            for h in a["fp_keys"]:
                for j in posting_list[h]:
                    if j > i:
                        cand_shared[j] += 1

            for j, sh_cnt in cand_shared.items():
                if sh_cnt < min_shared_fps:
                    continue
                b = filtered_prepared[j]
                jaccard, containment, shared_cnt = _weighted_fp_similarity(
                    a["fp_keys"],
                    b["fp_keys"],
                    fp_weights,
                    min_shared_fps=min_shared_fps,
                    min_containment_len_ratio=min_containment_len_ratio,
                    large_block_fps=large_block_fps,
                )
                if max(jaccard, containment) < threshold:
                    continue

                first, second = (
                    (a, b)
                    if _canonical_user_key(a["user_id"]) <= _canonical_user_key(b["user_id"])
                    else (b, a)
                )

                inter = first["fp_keys"] & second["fp_keys"]
                by_file_a: dict[str, set[int]] = defaultdict(set)
                by_file_b: dict[str, set[int]] = defaultdict(set)
                for h in inter:
                    for fname, lns in first["fps"][h].items():
                        by_file_a[fname].update(lns)
                    for fname, lns in second["fps"][h].items():
                        by_file_b[fname].update(lns)

                lines_a = sorted(by_file_a.get(first["primary_file"], set()))
                lines_b = sorted(by_file_b.get(second["primary_file"], set()))
                shared_bug = bool(first["failed_error_hashes"] & second["failed_error_hashes"])
                time_gap = None
                if first["first_best_ts"] is not None and second["first_best_ts"] is not None:
                    time_gap = abs(int(first["first_best_ts"]) - int(second["first_best_ts"]))

                pair_key = _canonical_pair_key(first["user_id"], second["user_id"])
                is_suppressed = pair_key in excluded_pair_set
                if is_suppressed:
                    suppressed_pairs_total += 1
                else:
                    uf.union(first["user_id"], second["user_id"])

                rename_evidence = (
                    _analyze_pair_rename_and_fossils(
                        first.get("primary_code") or "",
                        second.get("primary_code") or "",
                    )
                    if not is_suppressed and (jaccard >= 0.70 or containment >= 0.85)
                    else None
                )

                matched_lines_obj: dict[str, Any] = {
                    "a": lines_a,
                    "b": lines_b,
                    "by_file": {
                        "a": {fn: sorted(lns) for fn, lns in by_file_a.items()},
                        "b": {fn: sorted(lns) for fn, lns in by_file_b.items()},
                    },
                }
                if rename_evidence is not None:
                    matched_lines_obj["rename_evidence"] = rename_evidence

                q_pairs.append(
                    {
                        "question_id": qid,
                        "user_id_a": first["user_id"],
                        "user_id_b": second["user_id"],
                        "submission_id_a": first["submission_id"],
                        "submission_id_b": second["submission_id"],
                        "ast_similarity": round(jaccard * 100, 1),
                        "containment": round(containment * 100, 1),
                        "shared_fp_count": shared_cnt,
                        "is_suppressed": is_suppressed,
                        "shared_bug_signal": shared_bug,
                        "time_gap_seconds": time_gap,
                        "matched_lines": matched_lines_obj,
                    }
                )

        root_to_cluster: dict[str, int] = {}
        for pair in q_pairs:
            if pair["is_suppressed"]:
                pair["cluster_id"] = None
                continue
            root = uf.find(pair["user_id_a"])
            if root not in root_to_cluster:
                root_to_cluster[root] = len(root_to_cluster) + 1
            pair["cluster_id"] = root_to_cluster[root]

        q_pairs.sort(key=lambda p: (not p["is_suppressed"], p["ast_similarity"], p["containment"]), reverse=True)
        all_pairs.extend(q_pairs)

    return {
        "algo_version": ALGO_VERSION,
        "pairs": all_pairs,
        "ai_signals": all_ai_signals,
        "stylometry": all_stylometry,
        "canary_sims": all_canary_sims,
        "strategies": all_strategies,
        "submission_fps": all_submission_fps,
        "cross_term_matches": all_cross_term_matches,
        "mass_convergence_alerts": mass_convergence_alerts,
        "stats": {
            "dropped_common_fps": dropped_common_fps_total,
            "skipped_short_submissions": skipped_short_submissions_total,
            "suppressed_pairs": suppressed_pairs_total,
        },
    }


def main() -> None:
    raw = sys.stdin.read()
    payload = json.loads(raw) if raw.strip() else {}
    if "--oral-defense" in sys.argv:
        raw_files = payload.get("files")
        questions = generate_oral_defense_questions(
            str(payload.get("code") or ""),
            starter_codes=payload.get("starter_codes"),
            files=raw_files if isinstance(raw_files, list) else None,
        )
        sys.stdout.write(json.dumps({"questions": questions}, ensure_ascii=False))
        return
    if "--ref-diff" in sys.argv:
        result = compute_reference_diff(payload)
        sys.stdout.write(json.dumps(result, ensure_ascii=False))
        return
    result = analyze(payload)
    sys.stdout.write(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
