<?php

declare(strict_types=1);

namespace App\Greeting;

use PersonalHub\Sdk\GraphQL\Connection as Page;
use Doctrine\DBAL\Connection;

/** Read side: admin reads from `greetings`, public reads only from `published_greetings`. */
final class GreetingQueries
{
    public function __construct(private readonly Connection $db)
    {
    }

    /** @return array<string, mixed> */
    public function adminList(?int $first, ?string $after): array
    {
        $first = Page::first($first);
        $afterId = Page::decodeCursor($after);
        $rows = $this->db->fetchAllAssociative(
            'SELECT * FROM greetings WHERE deleted_at IS NULL' . ($afterId !== null ? ' AND id < :after' : '') . ' ORDER BY id DESC LIMIT :limit',
            array_filter(['after' => $afterId, 'limit' => $first + 1], static fn ($v) => $v !== null),
        );
        $total = (int) $this->db->fetchOne('SELECT count(*) FROM greetings WHERE deleted_at IS NULL');

        return Page::build(array_map(self::adminGreeting(...), $rows), $first, $total);
    }

    /** @return array<string, mixed> most recently deleted first; the cursor is an offset */
    public function deletedList(?int $first, ?string $after): array
    {
        $first = Page::first($first);
        $offset = max(0, (int) base64_decode((string) $after, true));
        $rows = $this->db->fetchAllAssociative('SELECT * FROM greetings WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id LIMIT ? OFFSET ?', [$first + 1, $offset]);
        $nodes = array_map(self::adminGreeting(...), array_slice($rows, 0, $first));

        return ['nodes' => $nodes, 'totalCount' => (int) $this->db->fetchOne('SELECT count(*) FROM greetings WHERE deleted_at IS NOT NULL'),
            'pageInfo' => ['hasNextPage' => count($rows) > $first, 'endCursor' => $nodes === [] ? null : base64_encode((string) ($offset + count($nodes)))]];
    }

    /** @return ?array<string, mixed> */
    public function adminFind(string $id): ?array
    {
        if (!self::isUuid($id)) {
            return null;
        }
        $row = $this->db->fetchAssociative('SELECT * FROM greetings WHERE id = ?', [$id]);

        return $row === false ? null : self::adminGreeting($row);
    }

    /** @return array<string, mixed> */
    public function publicList(?int $first, ?string $after): array
    {
        $first = Page::first($first);
        $afterId = Page::decodeCursor($after);
        $rows = $this->db->fetchAllAssociative(
            'SELECT * FROM published_greetings' . ($afterId !== null ? ' WHERE id < :after' : '') . ' ORDER BY id DESC LIMIT :limit',
            array_filter(['after' => $afterId, 'limit' => $first + 1], static fn ($v) => $v !== null),
        );
        $total = (int) $this->db->fetchOne('SELECT count(*) FROM published_greetings');

        return Page::build(array_map(self::publicGreeting(...), $rows), $first, $total);
    }

    /** @return ?array<string, mixed> */
    public function publicFind(string $id): ?array
    {
        if (!self::isUuid($id)) {
            return null;
        }
        $row = $this->db->fetchAssociative('SELECT * FROM published_greetings WHERE id = ?', [$id]);

        return $row === false ? null : self::publicGreeting($row);
    }

    private static function isUuid(string $id): bool
    {
        return preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i', $id) === 1;
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private static function adminGreeting(array $row): array
    {
        return [
            'id' => $row['id'],
            'message' => $row['message'],
            'createdAt' => self::time($row['created_at']),
            'updatedAt' => self::time($row['updated_at']),
            'publishedAt' => self::time($row['published_at']),
            'deletedAt' => self::time($row['deleted_at']),
        ];
    }

    /**
     * @param array<string, mixed> $row
     * @return array<string, mixed>
     */
    private static function publicGreeting(array $row): array
    {
        return [
            'id' => $row['id'],
            'message' => $row['message'],
            'publishedAt' => self::time($row['published_at']),
        ];
    }

    /** Database timestamp => ISO 8601 in UTC with milliseconds. */
    private static function time(?string $value): ?string
    {
        return $value === null ? null : (new \DateTimeImmutable($value))
            ->setTimezone(new \DateTimeZone('UTC'))
            ->format('Y-m-d\TH:i:s.v\Z');
    }
}
