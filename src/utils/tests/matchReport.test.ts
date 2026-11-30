import { parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { describe, expect, test } from "vitest";
import { positionFromFen } from "../chessops";
import { buildMatchReport } from "../matchReport";
import { createNode, defaultTree, type TreeNode } from "../treeReducer";

function buildTree(moves: string[]) {
    const tree = defaultTree();
    let node: TreeNode = tree.root;

    for (const uci of moves) {
        const [position] = positionFromFen(node.fen);
        if (!position) {
            throw new Error(`Invalid FEN: ${node.fen}`);
        }
        const move = parseUci(uci);
        if (!move) {
            throw new Error(`Invalid move: ${uci}`);
        }
        const san = makeSan(position, move);
        position.play(move);
        const child = createNode({
            fen: makeFen(position.toSetup()),
            move,
            san,
            halfMoves: node.halfMoves + 1,
        });
        node.children.push(child);
        node = child;
    }

    return tree;
}

describe("match report", () => {
    test("describes ordinary and capturing moves in natural language", () => {
        const tree = buildTree(["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5c6"]);
        const report = buildMatchReport(tree.root, tree.headers);

        expect(report).toContain("White pawn moves to e4");
        expect(report).toContain("Black pawn moves to e5");
        expect(report).toContain("White knight moves to f3");
        expect(report).toContain("White bishop takes Black knight on c6");
        expect(report).toContain("SAN e4");
    });

    test("includes check, material difference and SAN", () => {
        const tree = buildTree(["e2e4", "e7e5", "d1h5", "b8c6", "h5f7"]);
        const report = buildMatchReport(tree.root, tree.headers);

        expect(report).toContain("White queen takes Black pawn on f7, check");
        expect(report).toContain("material +1 White");
        expect(report).toContain("SAN Qxf7+");
    });
});
