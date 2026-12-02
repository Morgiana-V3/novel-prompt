/** The JSON Schema subset used by tool inputs, outputs and runtime validation.
 * Schemas are application definitions; values arriving from clients stay unknown.
 */
export interface Schema extends Record<string, unknown> {
  type?: string | string[]
  anyOf?: Schema[]
  enum?: readonly unknown[]
  properties?: Record<string, Schema>
  required?: string[]
  additionalProperties?: boolean | Schema
  items?: Schema
  minimum?: number
  maximum?: number
  minLength?: number
  maxLength?: number
  minItems?: number
  maxItems?: number
  maxProperties?: number
}

/** Validate the JSON Schema subset used by our tools before any side effect. */
export function validateArguments(value: unknown, schema: Schema, path = 'arguments'): void {
  if (schema.anyOf) {
    const failures: string[] = []
    const matches = schema.anyOf.some((branch: Schema) => {
      try {
        validateArguments(value, branch, path)
        return true
      } catch (error) {
        failures.push((error as Error).message)
        return false
      }
    })
    if (!matches) {
      throw new Error(`${path} 不符合声明的结构：${failures.slice(0, 3).join('；')}`)
    }
  }
  const resolveTypes = () => {
    if (Array.isArray(schema.type)) {
      return schema.type
    }
    if (schema.type) {
      return [schema.type]
    }
    return []
  }
  const types = resolveTypes()
  const matches = (type: string) => {
    if (type === 'null') {
      return value === null
    }
    if (type === 'array') {
      return Array.isArray(value)
    }
    if (type === 'object') {
      return !!value && typeof value === 'object' && !Array.isArray(value)
    }
    if (type === 'integer') {
      return typeof value === 'number' && Number.isInteger(value)
    }
    if (type === 'number') {
      return typeof value === 'number' && Number.isFinite(value)
    }
    return typeof value === type
  }
  if (types.length && !types.some(matches)) {
    throw new Error(`${path} 类型无效，须为 ${types.join(' / ')}`)
  }
  if (schema.enum && !schema.enum.includes(value)) {
    throw new Error(`${path} 须为 ${schema.enum.join(' / ')}`)
  }
  if (value === null) {
    return
  }
  if (typeof value === 'number') {
    if (
      (schema.minimum !== undefined && value < schema.minimum) ||
      (schema.maximum !== undefined && value > schema.maximum)
    ) {
      throw new Error(`${path} 范围须为 ${schema.minimum ?? '-∞'}～${schema.maximum ?? '∞'}`)
    }
  }
  if (
    typeof value === 'string' &&
    ((schema.minLength !== undefined && value.length < schema.minLength) ||
      (schema.maxLength !== undefined && value.length > schema.maxLength))
  ) {
    throw new Error(`${path} 字符长度须为 ${schema.minLength ?? 0}～${schema.maxLength ?? '不限'}`)
  }
  if (Array.isArray(value)) {
    if (
      (schema.minItems !== undefined && value.length < schema.minItems) ||
      (schema.maxItems !== undefined && value.length > schema.maxItems)
    ) {
      throw new Error(`${path} 数量无效`)
    }
    const itemSchema = schema.items
    if (itemSchema) {
      value.forEach((item, i) => validateArguments(item, itemSchema, `${path}[${i}]`))
    }
  } else if (value && typeof value === 'object') {
    if (schema.maxProperties !== undefined && Object.keys(value).length > schema.maxProperties) {
      throw new Error(`${path} 字段数量超过限制`)
    }
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) {
        throw new Error(`${path} 缺少必填参数 ${key}`)
      }
    }
    for (const [key, item] of Object.entries(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, key)) {
        validateArguments(item, schema.properties[key], `${path}.${key}`)
      } else if (schema.additionalProperties === false) {
        throw new Error(`${path} 不支持参数 ${key}`)
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        validateArguments(item, schema.additionalProperties, `${path}.${key}`)
      }
    }
  }
}
