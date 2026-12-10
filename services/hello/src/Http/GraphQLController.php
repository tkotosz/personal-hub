<?php

declare(strict_types=1);

namespace App\Http;

use App\Greeting\GreetingSchemas;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpKernel\Attribute\AsController;
use Symfony\Component\Routing\Attribute\Route;

/**
 * Admin and public GraphQL endpoints (both federation subgraphs). No login check here: the
 * service is only reachable on the internal network, and gateway-admin checks the token.
 */
#[AsController]
final class GraphQLController
{
    public function __construct(
        private readonly GreetingSchemas $schemas,
    ) {
    }

    #[Route('/graphql/admin', methods: ['POST'])]
    public function admin(Request $request): JsonResponse
    {
        $body = self::body($request);

        return $body === null ? self::badRequest() : new JsonResponse($this->schemas->admin()->execute($body, []));
    }

    #[Route('/graphql/public', methods: ['POST'])]
    public function public(Request $request): JsonResponse
    {
        $body = self::body($request);

        return $body === null ? self::badRequest() : new JsonResponse($this->schemas->public()->execute($body, []));
    }

    /** @return ?array<string, mixed> */
    private static function body(Request $request): ?array
    {
        $body = json_decode($request->getContent(), true);

        return is_array($body) && is_string($body['query'] ?? null) ? $body : null;
    }

    private static function badRequest(): JsonResponse
    {
        return new JsonResponse(['errors' => [['message' => 'Expected a JSON body with a "query" string.']]], 400);
    }
}
