<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\Http;

use Symfony\Component\EventDispatcher\Attribute\AsEventListener;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\Event\ResponseEvent;
use Symfony\Component\HttpKernel\KernelEvents;
use Symfony\Component\Uid\Uuid;

/**
 * The correlation id of the current request: taken from the `x-correlation-id` header or
 * created, returned in the response, written into logs and recorded events.
 */
final class CorrelationId
{
    private ?string $current = null;

    public function current(): ?string
    {
        return $this->current;
    }

    #[AsEventListener(event: KernelEvents::REQUEST, priority: 1000)]
    public function onRequest(RequestEvent $event): void
    {
        if ($event->isMainRequest()) {
            $this->current = $event->getRequest()->headers->get('x-correlation-id') ?? Uuid::v7()->toRfc4122();
        }
    }

    #[AsEventListener(event: KernelEvents::RESPONSE)]
    public function onResponse(ResponseEvent $event): void
    {
        if ($event->isMainRequest() && $this->current !== null) {
            $event->getResponse()->headers->set('x-correlation-id', $this->current);
        }
    }
}
