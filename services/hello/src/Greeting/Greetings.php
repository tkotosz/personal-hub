<?php

declare(strict_types=1);

namespace App\Greeting;

use PersonalHub\Sdk\Events\EventRecorder;
use Doctrine\DBAL\Connection;
use Symfony\Component\Uid\Uuid;

/**
 * Write side. Each change and its event are stored in one transaction.
 * Every method returns a mutation payload: { greeting, userErrors }.
 */
final class Greetings
{
    public const MAX_LENGTH = 280;

    public function __construct(
        private readonly Connection $db,
        private readonly EventRecorder $events,
        private readonly GreetingQueries $queries,
    ) {
    }

    /** @return array{greeting: ?array<string, mixed>, userErrors: list<array<string, mixed>>} */
    public function create(string $message): array
    {
        $message = trim($message);
        if (($error = self::validateMessage($message, ['input', 'message'])) !== null) {
            return self::failed($error);
        }
        $id = Uuid::v7()->toRfc4122();

        $this->db->transactional(function (Connection $db) use ($id, $message): void {
            $db->executeStatement('INSERT INTO greetings (id, message, created_at, updated_at) VALUES (?, ?, now(), now())', [$id, $message]);
            $this->events->record('hello.greeting.created', $id, ['id' => $id]);
        });

        return self::succeeded($this->queries->adminFind($id));
    }

    /** @return array{greeting: ?array<string, mixed>, userErrors: list<array<string, mixed>>} */
    public function update(string $id, string $message): array
    {
        $message = trim($message);
        if (($error = self::validateMessage($message, ['input', 'message'])) !== null) {
            return self::failed($error);
        }
        if (($error = $this->checkEditable($id, ['input', 'id'])) !== null) {
            return self::failed($error);
        }

        $this->db->transactional(function (Connection $db) use ($id, $message): void {
            $db->executeStatement('UPDATE greetings SET message = ?, updated_at = now() WHERE id = ?', [$message, $id]);
            $this->events->record('hello.greeting.updated', $id, ['id' => $id]);
        });

        return self::succeeded($this->queries->adminFind($id));
    }

    /** @return array{greeting: ?array<string, mixed>, userErrors: list<array<string, mixed>>} */
    public function publish(string $id): array
    {
        if (($error = $this->checkEditable($id, ['id'])) !== null) {
            return self::failed($error);
        }

        $this->db->transactional(function (Connection $db) use ($id): void {
            $db->executeStatement('UPDATE greetings SET published_at = now() WHERE id = ?', [$id]);
            // The public read model gets a copy of exactly what is public.
            $db->executeStatement(<<<'SQL'
                INSERT INTO published_greetings (id, message, published_at)
                SELECT id, message, published_at FROM greetings WHERE id = ?
                ON CONFLICT (id) DO UPDATE SET message = excluded.message, published_at = excluded.published_at
                SQL, [$id]);
            $this->events->record('hello.greeting.published', $id, ['id' => $id]);
        });

        return self::succeeded($this->queries->adminFind($id));
    }

    /** @return array{greeting: ?array<string, mixed>, userErrors: list<array<string, mixed>>} */
    public function delete(string $id): array
    {
        if (($error = $this->checkEditable($id, ['id'])) !== null) {
            return self::failed($error);
        }

        $this->db->transactional(function (Connection $db) use ($id): void {
            $db->executeStatement('UPDATE greetings SET deleted_at = now() WHERE id = ?', [$id]);
            $db->executeStatement('DELETE FROM published_greetings WHERE id = ?', [$id]);
            $this->events->record('hello.greeting.deleted', $id, ['id' => $id]);
        });

        return self::succeeded($this->queries->adminFind($id));
    }

    /**
     * @param list<string> $path
     * @return ?array{path: list<string>, code: string, message: string}
     */
    private static function validateMessage(string $message, array $path): ?array
    {
        return match (true) {
            $message === '' => ['path' => $path, 'code' => 'REQUIRED', 'message' => 'The message is empty.'],
            mb_strlen($message) > self::MAX_LENGTH => ['path' => $path, 'code' => 'TOO_LONG', 'message' => sprintf('The message is longer than %d characters.', self::MAX_LENGTH)],
            default => null,
        };
    }

    /** @return array{greeting: ?array<string, mixed>, userErrors: list<array<string, mixed>>} */
    public function restore(string $id): array
    {
        $greeting = $this->queries->adminFind($id);
        if ($greeting === null || $greeting['deletedAt'] === null) {
            return self::failed(['path' => ['id'], 'code' => 'NOT_DELETED', 'message' => 'No deleted greeting with this id.']);
        }
        $this->db->transactional(function (Connection $db) use ($id): void {
            $db->executeStatement('UPDATE greetings SET deleted_at = NULL, published_at = NULL, updated_at = now() WHERE id = ?', [$id]);
            $this->events->record('hello.greeting.restored', $id, ['id' => $id]);
        });

        return self::succeeded($this->queries->adminFind($id));
    }


    /**
     * @param list<string> $path
     * @return ?array{path: list<string>, code: string, message: string}
     */
    private function checkEditable(string $id, array $path): ?array
    {
        $greeting = $this->queries->adminFind($id);

        return match (true) {
            $greeting === null => ['path' => $path, 'code' => 'NOT_FOUND', 'message' => 'No greeting with this id.'],
            $greeting['deletedAt'] !== null => ['path' => $path, 'code' => 'DELETED', 'message' => 'The greeting is deleted.'],
            default => null,
        };
    }

    /**
     * @param ?array<string, mixed> $greeting
     * @return array{greeting: ?array<string, mixed>, userErrors: list<array<string, mixed>>}
     */
    private static function succeeded(?array $greeting): array
    {
        return ['greeting' => $greeting, 'userErrors' => []];
    }

    /**
     * @param array{path: list<string>, code: string, message: string} $error
     * @return array{greeting: ?array<string, mixed>, userErrors: list<array<string, mixed>>}
     */
    private static function failed(array $error): array
    {
        return ['greeting' => null, 'userErrors' => [$error]];
    }
}
