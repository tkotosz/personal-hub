<?php

declare(strict_types=1);

namespace App\Greeting;

use PersonalHub\Sdk\GraphQL\Endpoint;
use PersonalHub\Sdk\GraphQL\Federation;
use Psr\Log\LoggerInterface;

/** The two GraphQL endpoints of this service: schema file + resolver map each. */
final class GreetingSchemas
{
    public function __construct(
        private readonly Greetings $greetings,
        private readonly GreetingQueries $queries,
        private readonly LoggerInterface $logger,
        private readonly string $schemaDir,
    ) {
    }

    public function admin(): Endpoint
    {
        $sdl = (string) file_get_contents($this->schemaDir . '/admin.graphql');

        return new Endpoint($sdl, [
            ...Federation::resolvers($sdl, [
                'Greeting' => fn (array $key): ?array => $this->queries->adminFind((string) $key['id']),
            ]),
            'Query.greetings' => fn ($root, array $args): array => $this->queries->adminList($args['first'] ?? null, $args['after'] ?? null),
            'Query.greeting' => fn ($root, array $args): ?array => $this->queries->adminFind($args['id']),
            'Mutation.createGreeting' => fn ($root, array $args): array => $this->greetings->create($args['input']['message']),
            'Mutation.updateGreeting' => fn ($root, array $args): array => $this->greetings->update($args['input']['id'], $args['input']['message']),
            'Mutation.publishGreeting' => fn ($root, array $args): array => $this->greetings->publish($args['id']),
            'Mutation.deleteGreeting' => fn ($root, array $args): array => $this->greetings->delete($args['id']),
            'Mutation.restoreGreeting' => fn ($root, array $args): array => $this->greetings->restore($args['id']),
            'Query.deletedGreetings' => fn ($root, array $args): array => $this->queries->deletedList($args['first'] ?? null, $args['after'] ?? null),
        ], $this->logger);
    }

    public function public(): Endpoint
    {
        $sdl = (string) file_get_contents($this->schemaDir . '/public.graphql');

        return new Endpoint($sdl, [
            ...Federation::resolvers($sdl, [
                'PublicGreeting' => fn (array $key): ?array => $this->queries->publicFind((string) $key['id']),
            ]),
            'Query.publicGreetings' => fn ($root, array $args): array => $this->queries->publicList($args['first'] ?? null, $args['after'] ?? null),
        ], $this->logger);
    }
}
