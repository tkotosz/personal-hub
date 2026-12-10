<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\GraphQL;

/**
 * Cursor pagination helpers: `list(first, after)` => { nodes, pageInfo, totalCount }.
 * A cursor is the base64 of the last node's id (UUIDv7, so ids sort by creation time).
 */
final class Connection
{
    public const MAX_FIRST = 100;

    /**
     * @param list<array<string, mixed>> $rowsPlusOne up to $first + 1 rows; the extra one only signals a next page
     * @return array{nodes: list<array<string, mixed>>, pageInfo: array{hasNextPage: bool, endCursor: ?string}, totalCount: int}
     */
    public static function build(array $rowsPlusOne, int $first, int $totalCount): array
    {
        $nodes = array_slice($rowsPlusOne, 0, $first);
        $last = $nodes === [] ? null : $nodes[array_key_last($nodes)];

        return [
            'nodes' => $nodes,
            'pageInfo' => [
                'hasNextPage' => count($rowsPlusOne) > $first,
                'endCursor' => $last === null ? null : self::encodeCursor((string) $last['id']),
            ],
            'totalCount' => $totalCount,
        ];
    }

    public static function first(?int $first): int
    {
        return max(1, min($first ?? 20, self::MAX_FIRST));
    }

    public static function encodeCursor(string $id): string
    {
        return base64_encode($id);
    }

    public static function decodeCursor(?string $cursor): ?string
    {
        if ($cursor === null) {
            return null;
        }
        $id = base64_decode($cursor, true);

        return is_string($id) && preg_match('/^[0-9a-f-]{36}$/', $id) === 1 ? $id : null;
    }
}
