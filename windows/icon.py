"""Generate the Windows icon using the same waveform as the Android launcher."""
import os
from pathlib import Path
from PIL import Image, ImageDraw

image = Image.new('RGBA', (864, 864))
draw = ImageDraw.Draw(image)
draw.rounded_rectangle((0, 0, 863, 863), radius=192, fill='#0B0E14')
for index, height in enumerate((52, 135, 242, 173, 81)):
    x = 152 + index * 140
    draw.rounded_rectangle((x-39,432-height-39,x+39,432+height+39),radius=39,
                           fill=(89-index*5,232-index*4,189+index*14))
image.save(Path(os.environ['STUDIO_BUILD'])/'studio.ico', sizes=[(n,n) for n in (16,24,32,48,64,128,256)])
