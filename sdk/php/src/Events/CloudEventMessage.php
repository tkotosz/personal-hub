<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\Events;

use CloudEvents\V1\CloudEventInterface;

/** A CloudEvent travelling through Symfony Messenger (outbox, then the broker). */
final readonly class CloudEventMessage
{
    public function __construct(public CloudEventInterface $event)
    {
    }
}
