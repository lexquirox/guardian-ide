import { ChangeDetectionStrategy, Component } from '@angular/core';
import { ChatBubble } from '../shared/chat-bubble';

/**
 * El chat con la IA en su propia ventana (escritorio): para conversar al lado del editor
 * o de la ejecución, en otro monitor si quieres. Es el mismo chat y las mismas conversaciones.
 */
@Component({
  selector: 'app-conversacion',
  imports: [ChatBubble],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-chat-bubble [page]="true" />`,
  styles: `
    :host { display: flex; flex-direction: column; height: 100dvh; background: var(--color-surface); }
  `,
})
export class Conversacion {}
