import { isNormal, squareFile, squareRank, type Square } from "chessops";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";
import { treeIteratorMainLine } from "@/utils/treeReducer";
import { getMaterialDiff } from "./chess";
import { positionFromFen } from "./chessops";
import { formatScore } from "./score";

const ROLE_NAMES: Record<string, string> = {
    pawn: "pawn",
    knight: "knight",
    bishop: "bishop",
    rook: "rook",
    queen: "queen",
    king: "king",
};

function squareName(square: Square): string {
    return `${"abcdefgh"[squareFile(square)]}${squareRank(square) + 1}`;
}

function formatMaterial(difference: number): string {
    if (difference === 0) {
        return "material even";
    }
    return `material ${difference > 0 ? "+" : ""}${difference} White`;
}

/**
 * Turns one move node into a sentence such as
 * "White knight takes Black bishop on c3, check."
 */
export function describeMove(parentFen: string, node: TreeNode): string | null {
    if (!node.san || !node.move) {
        return null;
    }

    const san = node.san;
    const [position] = positionFromFen(parentFen);
    if (!position) {
        return null;
    }

    const colorName = position.turn === "white" ? "White" : "Black";
    const opponentColorName = position.turn === "white" ? "Black" : "White";

    let description: string;

    if (san.startsWith("O-O-O")) {
        description = `${colorName} castles queenside`;
    } else if (san.startsWith("O-O")) {
        description = `${colorName} castles kingside`;
    } else if (isNormal(node.move)) {
        const piece = position.board.get(node.move.from);
        const roleName = piece ? ROLE_NAMES[piece.role] : "";
        const destination = squareName(node.move.to);
        const capturedPiece = position.board.get(node.move.to);
        const enPassant =
            !capturedPiece && position.epSquare === node.move.to && piece?.role === "pawn";

        if (capturedPiece) {
            const capturedColor = capturedPiece.color === "white" ? "White" : "Black";
            description = `${colorName} ${roleName} takes ${capturedColor} ${
                ROLE_NAMES[capturedPiece.role]
            } on ${destination}`;
        } else if (enPassant) {
            description = `${colorName} pawn takes ${opponentColorName} pawn on ${destination} en passant`;
        } else {
            description = `${colorName} ${roleName} moves to ${destination}`;
        }

        if (node.move.promotion) {
            description += ` and promotes to ${ROLE_NAMES[node.move.promotion]}`;
        }
    } else {
        description = `${colorName} plays ${san}`;
    }

    const [after] = positionFromFen(node.fen);
    if (after?.isCheckmate()) {
        description += ", checkmate";
    } else if (after?.isCheck()) {
        description += ", check";
    }

    return description;
}

export function buildMatchReport(root: TreeNode, headers: GameHeaders): string {
    const lines: string[] = [
        `White: ${headers.white || "White"}`,
        `Black: ${headers.black || "Black"}`,
    ];
    if (headers.event) lines.push(`Event: ${headers.event}`);
    if (headers.site) lines.push(`Site: ${headers.site}`);
    if (headers.date) lines.push(`Date: ${headers.date}`);
    if (headers.time_control) lines.push(`Time control: ${headers.time_control}`);
    if (headers.white_elo != null) lines.push(`White Elo: ${headers.white_elo}`);
    if (headers.black_elo != null) lines.push(`Black Elo: ${headers.black_elo}`);
    lines.push(`Result: ${headers.result}`);
    lines.push("");

    let previous = root;
    let turn: "white" | "black" = root.halfMoves % 2 === 1 ? "black" : "white";

    for (const { node } of treeIteratorMainLine(root)) {
        if (!node.san) {
            continue;
        }

        const description = describeMove(previous.fen, node) ?? node.san;
        const materialDiff = getMaterialDiff(node.fen)?.diff ?? 0;
        const scoreText = node.score ? `; eval ${formatScore(node.score.value, 1)}` : "";
        lines.push(
            `${turn === "white" ? "White" : "Black"}: ${description}. (${formatMaterial(
                materialDiff,
            )}; SAN ${node.san}${scoreText})`,
        );

        previous = node;
        turn = turn === "white" ? "black" : "white";
    }

    return lines.join("\n");
}
