<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\Tests\GraphQL;

use PersonalHub\Sdk\GraphQL\Endpoint;
use PersonalHub\Sdk\GraphQL\Federation;
use PHPUnit\Framework\TestCase;
use Psr\Log\NullLogger;

final class FederationTest extends TestCase
{
    private const SDL = <<<'SDL'
        extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@key", "@shareable"])
        type Thing @key(fields: "id") { id: ID! name: String! }
        type Query { things: [Thing!]! }
        type Mutation { rename(id: ID!, name: String!): Thing! }
        SDL;

    private function endpoint(): Endpoint
    {
        return new Endpoint(self::SDL, [
            ...Federation::resolvers(self::SDL, ['Thing' => fn (array $key) => $key['id'] === '1' ? ['id' => '1', 'name' => 'one'] : null]),
            'Mutation.rename' => fn ($root, array $args) => ['id' => $args['id'], 'name' => $args['name']],
        ], new NullLogger());
    }

    public function testServiceReturnsTheSdlExactlyAsWritten(): void
    {
        $result = $this->endpoint()->execute(['query' => '{ _service { sdl } }'], []);

        self::assertSame(self::SDL, $result['data']['_service']['sdl']);
    }

    public function testEntitiesResolvesKnownKeysAndNullForUnknown(): void
    {
        $result = $this->endpoint()->execute([
            'query' => 'query($r: [_Any!]!) { _entities(representations: $r) { ... on Thing { name } } }',
            'variables' => ['r' => [['__typename' => 'Thing', 'id' => '1'], ['__typename' => 'Thing', 'id' => '2']]],
        ], []);

        self::assertSame([['name' => 'one'], null], $result['data']['_entities']);
    }

    public function testMutationsAreKept(): void
    {
        $result = $this->endpoint()->execute(['query' => 'mutation { rename(id: "1", name: "uno") { name } }'], []);

        self::assertSame(['rename' => ['name' => 'uno']], $result['data']);
    }

    public function testASubgraphWithOnlyEntitiesGetsAQueryType(): void
    {
        $sdl = 'type Thing @key(fields: "id") { id: ID! }';
        $endpoint = new Endpoint($sdl, Federation::resolvers($sdl, ['Thing' => fn (array $key) => ['id' => $key['id']]]), new NullLogger());

        $result = $endpoint->execute([
            'query' => 'query($r: [_Any!]!) { _service { sdl } _entities(representations: $r) { ... on Thing { id } } }',
            'variables' => ['r' => [['__typename' => 'Thing', 'id' => '7']]],
        ], []);

        self::assertSame(['_service' => ['sdl' => $sdl], '_entities' => [['id' => '7']]], $result['data']);
    }

    public function testReferenceStubsAreNotEntities(): void
    {
        $sdl = 'type Thing @key(fields: "id") { id: ID! other: Other } type Other @key(fields: "id", resolvable: false) { id: ID! } type Query { thing: Thing }';
        $endpoint = new Endpoint($sdl, Federation::resolvers($sdl, ['Thing' => fn () => null]), new NullLogger());

        $union = $endpoint->execute(['query' => '{ __type(name: "_Entity") { possibleTypes { name } } }'], [])['data']['__type']['possibleTypes'];
        self::assertSame([['name' => 'Thing']], $union);
    }

    public function testServiceSdlQueryDetection(): void
    {
        self::assertTrue(Endpoint::isServiceSdlQuery('{ _service { sdl } }'));
        self::assertTrue(Endpoint::isServiceSdlQuery('query Sdl { __typename _service { sdl } }'));
        self::assertFalse(Endpoint::isServiceSdlQuery('{ _service { sdl } things { id } }'));
        self::assertFalse(Endpoint::isServiceSdlQuery('mutation { rename(id: "1", name: "x") { id } }'));
        self::assertFalse(Endpoint::isServiceSdlQuery('{ _service { sdl } } mutation M { rename(id: "1", name: "x") { id } }'));
        self::assertFalse(Endpoint::isServiceSdlQuery('not graphql'));
        self::assertFalse(Endpoint::isServiceSdlQuery('{ __typename }'));
    }
}
