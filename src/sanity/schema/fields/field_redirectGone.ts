import {createElement} from 'react';
import {FieldDescription} from '../../utils/FieldDescription.tsx';

export const field_redirectGone = {
  name: 'field_redirectGone',
  title: 'Remove Page (410 Gone)',
  description: createElement(FieldDescription,{description:'Turn on to take the From URL down completely instead of redirecting it. The URL then returns 410 Gone, which tells Google to drop it, and the To URL is ignored. Use this for privacy takedown requests. For a /people profile URL, every spelling of the name that ends in the same 8-character ID is removed too.',example:'/people/jane-doe-1a2b3c4d'}),
  options: {
    collapsible: false,
  },
  initialValue: false,
  type: 'boolean',
}
