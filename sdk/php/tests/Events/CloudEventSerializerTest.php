<?php

declare(strict_types=1);

namespace PersonalHub\Sdk\Tests\Events;

use CloudEvents\V1\CloudEvent;
use PersonalHub\Sdk\Events\CloudEventMessage;
use PersonalHub\Sdk\Events\CloudEventSerializer;
use PHPUnit\Framework\TestCase;
use Symfony\Component\Messenger\Envelope;
use Symfony\Component\Messenger\Exception\MessageDecodingFailedException;

final class CloudEventSerializerTest extends TestCase
{
    public function testMessagesArePlainCloudEventsJson(): void
    {
        $event = new CloudEvent(id: 'e1', source: 'hello', type: 'hello.greeting.published', data: ['id' => 'g1'],
            dataContentType: 'application/json', subject: 'g1', time: new \DateTimeImmutable('2026-11-25T10:00:00Z'),
            extensions: ['traceparent' => '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01']);
        $serializer = new CloudEventSerializer();

        $encoded = $serializer->encode(new Envelope(new CloudEventMessage($event)));
        $json = json_decode($encoded['body'], true);
        self::assertSame(['1.0', 'hello.greeting.published', 'g1', ['id' => 'g1']], [$json['specversion'], $json['type'], $json['subject'], $json['data']]);
        self::assertSame('00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01', $encoded['headers']['traceparent']);

        $decoded = $serializer->decode($encoded)->getMessage();
        self::assertInstanceOf(CloudEventMessage::class, $decoded);
        self::assertSame('hello.greeting.published', $decoded->event->getType());
    }

    public function testRefusesMessagesThatAreNotCloudEvents(): void
    {
        $this->expectException(MessageDecodingFailedException::class);
        (new CloudEventSerializer())->decode(['body' => '{"hello": "world"}', 'headers' => []]);
    }
}
