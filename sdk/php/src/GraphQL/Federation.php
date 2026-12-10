<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\GraphQL;

use GraphQL\Language\AST\BooleanValueNode;
use GraphQL\Language\AST\DirectiveNode;
use GraphQL\Language\AST\ObjectTypeDefinitionNode;
use GraphQL\Language\Parser;
use GraphQL\Type\Schema;
use GraphQL\Utils\BuildSchema;
use GraphQL\Utils\SchemaExtender;

/**
 * Federation v2 subgraph support for a schema-first webonyx/graphql-php schema.
 *
 * The service's SDL stays exactly as written (it is what `_service { sdl }` returns);
 * this adds the federation directives, `_service` and, when the SDL has `@key` types,
 * the `_Entity` union and `_entities`.
 */
final class Federation
{
    private const DEFINITIONS = <<<'SDL'
        scalar _Any
        scalar FieldSet
        scalar link__Import
        directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
        directive @key(fields: FieldSet!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
        directive @shareable repeatable on OBJECT | FIELD_DEFINITION
        type _Service { sdl: String! }
        SDL;

    public static function buildSchema(string $serviceSdl): Schema
    {
        $entities = self::entityTypeNames($serviceSdl);
        // A subgraph that only resolves entities has no Query type of its own.
        $queryType = self::hasQueryType($serviceSdl) ? '' : "\ntype Query { _service: _Service! }";
        $schema = BuildSchema::build($serviceSdl . "\n" . self::DEFINITIONS . $queryType);

        $extension = $queryType === '' ? 'extend type Query { _service: _Service! ' : 'extend type Query { ';
        if ($entities !== []) {
            $extension = 'union _Entity = ' . implode(' | ', $entities) . "\n"
                . $extension . '_entities(representations: [_Any!]!): [_Entity]! ';
        }
        if ($extension === 'extend type Query { ') {
            return $schema;
        }

        return SchemaExtender::extend($schema, Parser::parse($extension . '}'));
    }

    /**
     * Resolvers for `_service` and `_entities`.
     *
     * @param array<string, callable(array<string, mixed>): ?array<string, mixed>> $referenceResolvers
     *        entity type name => function that loads the entity from its key fields
     * @return array<string, callable>
     */
    public static function resolvers(string $serviceSdl, array $referenceResolvers): array
    {
        return [
            'Query._service' => fn (): array => ['sdl' => $serviceSdl],
            'Query._entities' => fn (mixed $root, array $args): array => array_map(
                static function (array $representation) use ($referenceResolvers): ?array {
                    $type = $representation['__typename'];
                    $entity = ($referenceResolvers[$type])($representation);

                    return $entity === null ? null : $entity + ['__typename' => $type];
                },
                $args['representations'],
            ),
        ];
    }

    private static function hasQueryType(string $serviceSdl): bool
    {
        foreach (Parser::parse($serviceSdl)->definitions as $definition) {
            if ($definition instanceof ObjectTypeDefinitionNode && $definition->name->value === 'Query') {
                return true;
            }
        }

        return false;
    }

    /** `@key(..., resolvable: false)` marks a reference stub to another service's entity. */
    private static function isUnresolvable(DirectiveNode $key): bool
    {
        foreach ($key->arguments as $argument) {
            if ($argument->name->value === 'resolvable' && $argument->value instanceof BooleanValueNode) {
                return !$argument->value->value;
            }
        }

        return false;
    }

    /** @return list<string> object types this service resolves (a @key that is not a stub) */
    private static function entityTypeNames(string $serviceSdl): array
    {
        $names = [];
        foreach (Parser::parse($serviceSdl)->definitions as $definition) {
            if (!$definition instanceof ObjectTypeDefinitionNode) {
                continue;
            }
            foreach ($definition->directives as $directive) {
                if ($directive->name->value === 'key' && !self::isUnresolvable($directive)) {
                    $names[] = $definition->name->value;
                    break;
                }
            }
        }

        return $names;
    }
}
