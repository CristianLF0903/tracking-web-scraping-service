import Event from '../models/Event.js';

/**
 * Registra un evento de auditoría en la colección `events`.
 */
export async function recordEvent({
    orderId,
    fulfillmentId = null,
    type,
    field = '',
    previousValue = null,
    newValue = null,
    source,
    metadata = {},
    occurredAt = new Date(),
}) {
    return Event.create({
        orderId: String(orderId),
        fulfillmentId,
        type,
        field,
        previousValue,
        newValue,
        source,
        metadata,
        occurredAt,
    });
}
