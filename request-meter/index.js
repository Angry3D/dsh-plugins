import Schema from '@deepseek-ai/schemastery'

/** One persistent, live position shared by every request-meter surface. */
export const Config = Schema.object({
  position: Schema.union(['composer', 'header'])
    .default('composer')
    .description('Display position: below the composer or in the conversation header.')
    .volatile(),
})

/** The Client owns readings; Settings owns configuration validation and persistence. */
export function apply(ctx, config) {
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })

  ctx.inject(['tools'], (child) => {
    child.effect(() => child.tools.register({
      name: 'request_meter_position',
      description: 'Read or change the request meter display position. Changes are saved for all sessions in this profile.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['get', 'set'] },
          position: {
            type: 'string',
            enum: ['composer', 'header'],
            description: 'Required for set; ignored for get. composer places the meter below the input; header places it at the top.',
          },
          expectedRevision: {
            type: 'integer',
            description: 'Optional non-negative revision returned by get; ignored for get. set rejects if the settings have changed.',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            position: { type: 'string', enum: ['composer', 'header'] },
            configurationAvailable: {
              type: 'boolean',
              description: 'Whether Settings serves this entry. Individual writes may still be rejected.',
            },
            revision: { type: 'integer' },
          },
          required: ['position', 'configurationAvailable'],
          additionalProperties: false,
        },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      host: 'independent',
      isConcurrencySafe: (args) => args.action === 'get',
      async execute(args, exec) {
        exec.signal.throwIfAborted()
        if (args.action !== 'get' && args.action !== 'set') {
          throw new TypeError('action must be get or set')
        }
        // Some native callers materialize optional fields. A read never writes,
        // so ignore write-only fields rather than requiring the caller to omit them.
        if (args.action === 'set' && args.position !== 'composer' && args.position !== 'header') {
          throw new TypeError('set requires position to be composer or header')
        }
        if (args.action === 'set' && args.expectedRevision !== undefined && (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0)) {
          throw new TypeError('expectedRevision must be a non-negative safe integer')
        }

        // Settings uses the profile patch id, not the Loader's qualified entry.id.
        const ns = ctx.fiber.entry?.options.id
        const settings = ctx.get('settings')
        if (args.action === 'set') {
          if (!ns) throw new Error('Request meter position cannot be saved: this plugin has no profile entry.')
          if (settings === undefined) throw new Error('Request meter position cannot be saved: the settings service is unavailable in this profile.')
          // ConfigForms.set() on the Client delegates to this exact Host operation.
          await settings.mutate(ns, [{ op: 'set', path: ['position'], value: args.position }], args.expectedRevision)
        }

        const descriptor = ns && settings?.describe({ redactSecrets: true }).find(row => row.ns === ns)
        return {
          position: config.position.get(),
          configurationAvailable: Boolean(descriptor),
          ...(descriptor ? { revision: descriptor.revision } : {}),
        }
      },
    }))
  })
}
