"""
Implementasi algoritma FP-Growth (Frequent Pattern Growth) dari nol.

Tahapan (sesuai Bab 1 & 3 proposal):
  1. Hitung frekuensi tiap item (scan database pertama)
  2. Buang item di bawah minimum support, urutkan item per transaksi secara menurun
  3. Bangun FP-Tree (scan database kedua)
  4. Gali frequent itemset dari conditional pattern base / conditional FP-Tree
  5. Bentuk aturan asosiasi + hitung Support, Confidence, Lift Ratio
"""
import math
from collections import defaultdict
from itertools import combinations


class Node:
    __slots__ = ("item", "count", "parent", "children", "link")

    def __init__(self, item, parent):
        self.item = item
        self.count = 0
        self.parent = parent
        self.children = {}
        self.link = None


class FPTree:
    def __init__(self):
        self.root = Node(None, None)
        self.header = {}  # item -> {"count": int, "head": Node, "tail": Node}

    def insert(self, items, count=1):
        node = self.root
        for it in items:
            child = node.children.get(it)
            if child is None:
                child = Node(it, node)
                node.children[it] = child
                h = self.header.get(it)
                if h is None:
                    self.header[it] = {"count": 0, "head": child, "tail": child}
                else:
                    h["tail"].link = child
                    h["tail"] = child
            child.count += count
            self.header[it]["count"] += count
            node = child


def _ranking(counts):
    """Urutan item: frekuensi menurun, tie-breaker id item."""
    order = sorted(counts, key=lambda i: (-counts[i], i))
    return {it: r for r, it in enumerate(order)}


def build_tree(transactions, min_count):
    counts = defaultdict(int)
    for t in transactions:                      # scan #1
        for it in t:
            counts[it] += 1
    counts = {i: c for i, c in counts.items() if c >= min_count}
    rank = _ranking(counts)
    tree = FPTree()
    for t in transactions:                      # scan #2
        items = sorted((i for i in t if i in rank), key=rank.get)
        if items:
            tree.insert(items)
    return tree, counts, rank


def _mine(tree, min_count, suffix, out, max_len):
    # mulai dari item paling jarang (dasar header table)
    for item in sorted(tree.header, key=lambda i: (tree.header[i]["count"], i)):
        new = suffix | {item}
        out[frozenset(new)] = tree.header[item]["count"]
        if max_len and len(new) >= max_len:
            continue
        # conditional pattern base
        paths = []
        node = tree.header[item]["head"]
        while node is not None:
            path, p = [], node.parent
            while p.parent is not None:
                path.append(p.item)
                p = p.parent
            if path:
                paths.append((path[::-1], node.count))
            node = node.link
        cnt = defaultdict(int)
        for path, c in paths:
            for i in path:
                cnt[i] += c
        cnt = {i: c for i, c in cnt.items() if c >= min_count}
        if not cnt:
            continue
        rank = _ranking(cnt)
        cond = FPTree()
        for path, c in paths:
            filtered = sorted((i for i in path if i in rank), key=rank.get)
            if filtered:
                cond.insert(filtered, c)
        if cond.header:
            _mine(cond, min_count, new, out, max_len)


def fpgrowth(transactions, min_support, min_confidence, min_lift=0.0, max_len=4):
    """
    transactions   : list of set/list item
    min_support    : 0..1  (proporsi transaksi)
    min_confidence : 0..1
    Return dict: n, min_count, item_counts, itemsets, rules, tree
    """
    transactions = [list(set(t)) for t in transactions if t]
    n = len(transactions)
    if n == 0:
        return {"n": 0, "min_count": 0, "item_counts": {}, "itemsets": {}, "rules": [], "tree": None}
    min_count = max(1, math.ceil(min_support * n - 1e-9))
    tree, item_counts, rank = build_tree(transactions, min_count)
    itemsets = {}
    _mine(tree, min_count, frozenset(), itemsets, max_len)

    rules = []
    for iset, cnt in itemsets.items():
        if len(iset) < 2:
            continue
        items = sorted(iset)
        for r in range(1, len(items)):
            for ante in combinations(items, r):
                a = frozenset(ante)
                c = iset - a
                sa, sc = itemsets.get(a), itemsets.get(c)
                if not sa or not sc:
                    continue
                conf = cnt / sa
                lift = conf / (sc / n)
                if conf + 1e-12 >= min_confidence and lift + 1e-12 >= min_lift:
                    rules.append({
                        "antecedent": sorted(a), "consequent": sorted(c),
                        "count": cnt, "support": cnt / n,
                        "confidence": conf, "lift": lift,
                    })
    rules.sort(key=lambda r: (-r["lift"], -r["confidence"], -r["support"]))
    return {"n": n, "min_count": min_count, "item_counts": item_counts,
            "rank": rank, "itemsets": itemsets, "rules": rules, "tree": tree}


def tree_outline(tree, names, max_depth=3, max_children=6):
    """Representasi FP-Tree sebagai dict bertingkat (dipangkas agar ringan)."""
    def walk(node, depth):
        kids = sorted(node.children.values(), key=lambda c: -c.count)
        out = []
        if depth >= max_depth:
            return out
        for k in kids[:max_children]:
            out.append({"item": names.get(k.item, str(k.item)), "count": k.count,
                        "children": walk(k, depth + 1)})
        return out
    return walk(tree.root, 0)


def brute_force(transactions, min_support, max_len=4):
    """Hitung manual (tanpa FP-Tree) seluruh itemset: dipakai untuk memvalidasi keluaran FP-Growth."""
    transactions = [sorted(set(t)) for t in transactions if t]
    n = len(transactions)
    min_count = max(1, math.ceil(min_support * n - 1e-9))
    cnt = defaultdict(int)
    for t in transactions:
        for r in range(1, min(max_len, len(t)) + 1):
            for c in combinations(t, r):
                cnt[frozenset(c)] += 1
    return {k: v for k, v in cnt.items() if v >= min_count}
