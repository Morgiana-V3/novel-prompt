import { validateArguments } from '../contracts/json-schema'

export interface ReferenceTargetOverride {
  characterId: string
  description?: string
  center?: { x: number; y: number }
}

export interface ReferenceBindingOverrides {
  targets?: ReferenceTargetOverride[]
  useCoords?: boolean
  useOrder?: boolean
}

const coordinate = { type: 'number', minimum: 0, maximum: 1 }
export const BINDING_OVERRIDES_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    targets: {
      type: 'array',
      maxItems: 22,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['characterId'],
        properties: {
          characterId: { type: 'string', maxLength: 80 },
          description: { type: 'string', maxLength: 30000 },
          center: {
            type: 'object',
            additionalProperties: false,
            required: ['x', 'y'],
            properties: { x: coordinate, y: coordinate },
          },
        },
      },
    },
    useCoords: { type: 'boolean' },
    useOrder: { type: 'boolean' },
  },
}

export function validBindingOverrides(value: unknown, targetIds?: string[]): boolean {
  if (value === undefined) {
    return true
  }
  if (!Array.isArray(targetIds)) {
    return false
  }
  try {
    validateArguments(value, BINDING_OVERRIDES_SCHEMA, 'bindingOverrides')
  } catch {
    return false
  }
  const targets = (value as ReferenceBindingOverrides).targets ?? []
  return (
    targets.every((target) => targetIds.includes(target.characterId)) &&
    new Set(targets.map((target) => target.characterId)).size === targets.length
  )
}

export function copyBindingOverrides(
  value?: ReferenceBindingOverrides,
): ReferenceBindingOverrides | undefined {
  if (!value) {
    return undefined
  }
  return {
    ...value,
    ...(value.targets && {
      targets: value.targets.map((target) => ({
        ...target,
        ...(target.center && { center: { ...target.center } }),
      })),
    }),
  }
}
