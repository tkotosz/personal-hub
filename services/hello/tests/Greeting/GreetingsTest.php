<?php

declare(strict_types=1);

namespace App\Tests\Greeting;

use App\Greeting\GreetingSchemas;
use Doctrine\DBAL\Connection;
use Symfony\Bundle\FrameworkBundle\Test\KernelTestCase;

/**
 * The admin and public schemas against the real database. Each test runs in a
 * transaction that is rolled back, so the database is left as it was.
 */
final class GreetingsTest extends KernelTestCase
{
    private Connection $db;
    private GreetingSchemas $schemas;

    protected function setUp(): void
    {
        self::bootKernel();
        $this->db = self::getContainer()->get(Connection::class);
        $this->schemas = self::getContainer()->get(GreetingSchemas::class);
        $this->db->beginTransaction();
    }

    protected function tearDown(): void
    {
        $this->db->rollBack();
        parent::tearDown();
    }

    /**
     * @param array<string, mixed> $variables
     * @return array<string, mixed>
     */
    private function admin(string $query, array $variables = []): array
    {
        return $this->schemas->admin()->execute(['query' => $query, 'variables' => $variables], []);
    }

    /** @return array<string, mixed> */
    private function public(string $query): array
    {
        return $this->schemas->public()->execute(['query' => $query], []);
    }

    private function create(string $message): string
    {
        $result = $this->admin('mutation($m: String!) { createGreeting(input: { message: $m }) { greeting { id } userErrors { code } } }', ['m' => $message]);

        return $result['data']['createGreeting']['greeting']['id'];
    }

    /** @return list<string> event types in the outbox for one greeting, oldest first */
    private function events(string $id): array
    {
        return $this->db->fetchFirstColumn("SELECT body::jsonb->>'type' FROM messenger_messages WHERE queue_name = 'outbox' AND body::jsonb->>'subject' = ? ORDER BY id", [$id]);
    }

    public function testCreateStoresADraftAndRecordsAnEvent(): void
    {
        $id = $this->create('  Hello, world  ');

        $greeting = $this->admin('query($id: ID!) { greeting(id: $id) { message publishedAt } }', ['id' => $id])['data']['greeting'];
        self::assertSame(['message' => 'Hello, world', 'publishedAt' => null], $greeting);
        self::assertSame(['hello.greeting.created'], $this->events($id));
        $publicIds = array_column($this->public('{ publicGreetings(first: 100) { nodes { id } } }')['data']['publicGreetings']['nodes'], 'id');
        self::assertNotContains($id, $publicIds);
    }

    public function testInvalidInputReturnsUserErrors(): void
    {
        $result = $this->admin('mutation { createGreeting(input: { message: "   " }) { greeting { id } userErrors { path code } } }');

        self::assertSame(['greeting' => null, 'userErrors' => [['path' => ['input', 'message'], 'code' => 'REQUIRED']]], $result['data']['createGreeting']);
    }

    public function testPublishCopiesToThePublicReadModel(): void
    {
        $id = $this->create('Hello, world');
        $this->admin('mutation($id: ID!) { publishGreeting(id: $id) { userErrors { code } } }', ['id' => $id]);

        $public = $this->public('{ publicGreetings { nodes { id message } totalCount } }')['data']['publicGreetings'];
        self::assertContains(['id' => $id, 'message' => 'Hello, world'], $public['nodes']);
        self::assertSame(['hello.greeting.created', 'hello.greeting.published'], $this->events($id));
    }

    public function testEditsStayPrivateUntilPublishedAgain(): void
    {
        $id = $this->create('Hello');
        $this->admin('mutation($id: ID!) { publishGreeting(id: $id) { userErrors { code } } }', ['id' => $id]);
        $this->admin('mutation($id: ID!) { updateGreeting(input: { id: $id, message: "Hello, edited" }) { userErrors { code } } }', ['id' => $id]);

        $find = fn () => $this->public('query { _entities(representations: [{ __typename: "PublicGreeting", id: "' . $id . '" }]) { ... on PublicGreeting { message } } }')['data']['_entities'][0]['message'];
        self::assertSame('Hello', $find());

        $this->admin('mutation($id: ID!) { publishGreeting(id: $id) { userErrors { code } } }', ['id' => $id]);
        self::assertSame('Hello, edited', $find());
    }

    public function testDeleteIsSoftAndRemovesThePublicCopy(): void
    {
        $id = $this->create('Bye');
        $this->admin('mutation($id: ID!) { publishGreeting(id: $id) { userErrors { code } } }', ['id' => $id]);
        $deleted = $this->admin('mutation($id: ID!) { deleteGreeting(id: $id) { greeting { deletedAt } } }', ['id' => $id])['data']['deleteGreeting']['greeting'];

        self::assertNotNull($deleted['deletedAt']);
        self::assertNull($this->public('query { _entities(representations: [{ __typename: "PublicGreeting", id: "' . $id . '" }]) { ... on PublicGreeting { id } } }')['data']['_entities'][0]);
        $again = $this->admin('mutation($id: ID!) { publishGreeting(id: $id) { userErrors { code } } }', ['id' => $id]);
        self::assertSame([['code' => 'DELETED']], $again['data']['publishGreeting']['userErrors']);
    }

    public function testOnlyGreetingIsAnEntity(): void
    {
        $union = $this->admin('{ __type(name: "_Entity") { possibleTypes { name } } }')['data']['__type']['possibleTypes'];

        self::assertSame([['name' => 'Greeting']], $union);
    }

    public function testRestoreAndPurge(): void
    {
        $kept = $this->create('Deleted yesterday');
        $old = $this->create('Deleted long ago');
        $this->admin('mutation($id: ID!) { deleteGreeting(id: $id) { userErrors { code } } }', ['id' => $kept]);
        $this->admin('mutation($id: ID!) { deleteGreeting(id: $id) { userErrors { code } } }', ['id' => $old]);
        $this->db->executeStatement("UPDATE greetings SET deleted_at = now() - interval '31 days' WHERE id = ?", [$old]);

        $deleted = array_column($this->admin('{ deletedGreetings(first: 100) { nodes { id } } }')['data']['deletedGreetings']['nodes'], 'id');
        self::assertContains($kept, $deleted);

        $restored = $this->admin('mutation($id: ID!) { restoreGreeting(id: $id) { greeting { deletedAt publishedAt } userErrors { code } } }', ['id' => $kept]);
        self::assertSame(['deletedAt' => null, 'publishedAt' => null], $restored['data']['restoreGreeting']['greeting']);

        $counts = self::getContainer()->get(\PersonalHub\Sdk\Purge\PurgeRunner::class)->run();
        self::assertGreaterThanOrEqual(1, $counts['greetings']);
        self::assertNull($this->db->fetchOne('SELECT id FROM greetings WHERE id = ?', [$old]) ?: null);
        self::assertNotFalse($this->db->fetchOne('SELECT id FROM greetings WHERE id = ?', [$kept]));
        self::assertContains('hello.greeting.purged', $this->events($old));
        self::assertContains('hello.greeting.restored', $this->events($kept));
    }

    public function testListPagesWithCursors(): void
    {
        $ids = [$this->create('one'), $this->create('two'), $this->create('three')];
        $page = fn (?string $after) => $this->admin('query($a: String) { greetings(first: 2, after: $a) { nodes { id } pageInfo { hasNextPage endCursor } totalCount } }', ['a' => $after])['data']['greetings'];

        $first = $page(null);
        self::assertSame([$ids[2], $ids[1]], array_column($first['nodes'], 'id'));
        self::assertTrue($first['pageInfo']['hasNextPage']);
        $second = $page($first['pageInfo']['endCursor']);
        self::assertSame($ids[0], $second['nodes'][0]['id']);
    }
}
