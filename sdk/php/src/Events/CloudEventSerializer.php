<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\Events;

use CloudEvents\Serializers\JsonDeserializer;
use CloudEvents\Serializers\JsonSerializer;
use CloudEvents\V1\CloudEventInterface;
use Symfony\Component\Messenger\Envelope;
use Symfony\Component\Messenger\Exception\MessageDecodingFailedException;
use Symfony\Component\Messenger\Transport\Serialization\SerializerInterface;

/**
 * Messages are plain CloudEvents JSON (structured mode), readable by consumers in any
 * language. The trace context travels in the `traceparent` header as well.
 */
final class CloudEventSerializer implements SerializerInterface
{
    /** @param array{body?: string, headers?: array<string, mixed>} $encodedEnvelope */
    public function decode(array $encodedEnvelope): Envelope
    {
        try {
            $event = JsonDeserializer::create()->deserializeStructured((string) ($encodedEnvelope['body'] ?? ''));
        } catch (\Throwable $e) {
            throw new MessageDecodingFailedException('Not a CloudEvent: ' . $e->getMessage(), 0, $e);
        }
        if (!$event instanceof CloudEventInterface) {
            throw new MessageDecodingFailedException('Only CloudEvents 1.0 are supported.');
        }

        return new Envelope(new CloudEventMessage($event));
    }

    /** @return array{body: string, headers: array<string, string>} */
    public function encode(Envelope $envelope): array
    {
        $message = $envelope->getMessage();
        if (!$message instanceof CloudEventMessage) {
            throw new \InvalidArgumentException('Only CloudEventMessage can be sent with this serializer.');
        }
        $traceparent = $message->event->getExtension('traceparent');

        return [
            'body' => JsonSerializer::create()->serializeStructured($message->event),
            'headers' => array_filter([
                'Content-Type' => 'application/cloudevents+json',
                'traceparent' => is_string($traceparent) ? $traceparent : null,
            ], static fn (?string $value) => $value !== null),
        ];
    }
}
