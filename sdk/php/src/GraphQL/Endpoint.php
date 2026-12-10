<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\GraphQL;

use GraphQL\Error\DebugFlag;
use GraphQL\Error\Error;
use GraphQL\Executor\Executor;
use GraphQL\GraphQL;
use GraphQL\Language\AST\FieldNode;
use GraphQL\Language\AST\OperationDefinitionNode;
use GraphQL\Language\Parser;
use GraphQL\Type\Definition\ResolveInfo;
use GraphQL\Type\Schema;
use Psr\Log\LoggerInterface;

/**
 * One GraphQL endpoint: a schema file plus an explicit "Type.field" => resolver map.
 * Fields without a resolver read the property of the same name from the parent value.
 */
final class Endpoint
{
    private Schema $schema;

    /** @param array<string, callable> $resolvers */
    public function __construct(
        private readonly string $sdl,
        private readonly array $resolvers,
        private readonly LoggerInterface $logger,
    ) {
        $this->schema = Federation::buildSchema($sdl);
    }

    /**
     * @param array<string, mixed> $request decoded JSON body: query, variables, operationName
     * @param array<string, mixed> $context passed to every resolver as the third argument
     * @return array<string, mixed>
     */
    public function execute(array $request, array $context): array
    {
        $resolvers = $this->resolvers;
        $fieldResolver = static function (mixed $parent, array $args, mixed $context, ResolveInfo $info) use ($resolvers): mixed {
            $resolver = $resolvers[$info->parentType->name . '.' . $info->fieldName] ?? null;

            return $resolver !== null
                ? $resolver($parent, $args, $context)
                : Executor::defaultFieldResolver($parent, $args, $context, $info);
        };

        $result = GraphQL::executeQuery(
            $this->schema,
            is_string($request['query'] ?? null) ? $request['query'] : '',
            null,
            $context,
            is_array($request['variables'] ?? null) ? $request['variables'] : null,
            is_string($request['operationName'] ?? null) ? $request['operationName'] : null,
            $fieldResolver,
        );

        $result->setErrorsHandler(function (array $errors, callable $formatter): array {
            foreach ($errors as $error) {
                if ($error->getPrevious() !== null) {
                    $this->logger->error('GraphQL resolver failed', ['exception' => $error->getPrevious()]);
                }
            }

            return array_map($formatter, $errors);
        });

        return $result->toArray(DebugFlag::NONE);
    }

    /** True when the query asks only for `_service` (the SDL used for schema composition). */
    public static function isServiceSdlQuery(string $query): bool
    {
        try {
            $document = Parser::parse($query);
        } catch (Error) {
            return false;
        }
        $asksForService = false;
        foreach ($document->definitions as $definition) {
            if (!$definition instanceof OperationDefinitionNode || $definition->operation !== 'query') {
                return false;
            }
            foreach ($definition->selectionSet->selections as $selection) {
                if (!$selection instanceof FieldNode || !in_array($selection->name->value, ['_service', '__typename'], true)) {
                    return false;
                }
                $asksForService = $asksForService || $selection->name->value === '_service';
            }
        }

        return $asksForService;
    }
}
