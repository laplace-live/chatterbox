import type { Signal } from '@preact/signals'
import type { ComponentChildren, InputHTMLAttributes } from 'preact'

import { Label } from './label'

export interface CheckboxProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'children' | 'class' | 'className' | 'role'> {
  /** Inline label; the input nests in its `<label>` so clicks toggle even without an `id`. */
  label: ComponentChildren
  /** Two-way binds `checked` to this signal, in place of `checked` + `onInput`. */
  bind?: Signal<boolean>
}

export function Checkbox({ label, id, disabled, bind, ...props }: CheckboxProps) {
  const bound: Pick<CheckboxProps, 'checked' | 'onInput'> = bind
    ? {
        checked: bind.value,
        onInput: e => {
          bind.value = e.currentTarget.checked
        },
      }
    : {}
  return (
    <Label htmlFor={id} disabled={!!disabled} className='inline-flex cursor-pointer items-center gap-1'>
      <input
        type='checkbox'
        id={id}
        disabled={disabled}
        class='m-0 cursor-pointer border-none accent-brand focus-visible:outline focus-visible:outline-offset-1 focus-visible:outline-brand focus-visible:outline-solid disabled:cursor-not-allowed'
        {...bound}
        {...props}
      />
      {label}
    </Label>
  )
}
